import {createRequire} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {buildCertificationIndex, sha256Canonical} from './certification-hash.mjs';
import {pureActionGrants} from './flatten-action-wrappers.mjs';
import {hasMechanics} from './mechanics.mjs';
import {collectReferenceIssues} from './mechanics-references.mjs';
import {engineExports, spellChecks} from './mechanics-scenarios.mjs';
import {repositoryRoot} from '../testing/runtime.mjs';
import {startTestStack} from '../testing/stack.mjs';
import {restoreCatalogSnapshot} from '../testing/catalog-snapshot.mjs';

const kinds = {spells: 'spell', actions: 'action', effects: 'passive_effect', cards: 'passive_effect'};
const specific = {
  spells: 'level, school, concentration, ritual, component_verbal, component_somatic, component_material, is_narrative',
  actions: 'related_actions, related_cards, is_narrative',
  effects: 'related_actions, related_effects, related_cards, repeatable, condition_description, script, properties, is_technical',
  cards: 'related_actions, related_effects, related_cards, is_template',
};
const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const contextual = new Set(['equipped_weapon_ammo', 'item', 'hit_die', 'self_item']);
const knownLegacy = new Set(['verified_mechanical', 'verified_narrative', 'partial', 'untested', 'known_mismatch']);

// Load exactly the UI's schema, compiler and payment code. No network or database adapter.
export async function loadEngine(directory) {
  const root = path.join(repositoryRoot, 'frontend');
  const {build} = createRequire(path.join(root, 'package.json'))('esbuild');
  const outfile = path.join(directory, 'audit-engine.mjs');
  await build({
    stdin: {resolveDir: root, contents: `
      ${engineExports}
      export {validateMechanics} from './src/engine/validateMechanics';
      export {projectRuleAction} from './src/canon/ruleActionProjection';
      export {materializeCatalogActionMechanics} from './src/canon/ruleActionProjectionCompatibility';
      export {resolveActionUsesRecovery, usesFromMechanics} from './src/engine/actionUses';
      export {canPay, pay, costKey} from './src/engine/cost';
      export {shortRest, longRest} from './src/engine/turn';
      export {evaluate, MissingVariableError} from './src/engine/formula';
      export {FIGHTER_CTX, freshFighterState} from './src/mvp/fixtures';
      export {ENTITY_SUPPORT_STATUSES, supportStatusOf, supportStatusPresentation, testCoverageOf} from './src/content/supportStatus';
    `},
    bundle: true, platform: 'node', format: 'esm', outfile,
  });
  return import(pathToFileURL(outfile).href);
}

// The disposable DB has no API or writers. Page each relation to stay well
// below the process output bound. Never select author, review notes or images.
export async function readCatalog(query) {
  const data = {};
  for (const [table, extra] of Object.entries({...specific, resources: null})) {
    const columns = extra === null ? 'id, resource_id, recharge' : `id, card_number, name, mechanics,
      coalesce(nullif(btrim(image_url), ''), nullif(btrim(image_cloudinary_url), '')) IS NOT NULL AS has_icon,
      jsonb_build_object('status', support->'status', 'limitations', support->'limitations',
        'test_coverage', support->'test_coverage') AS support, ${extra}`;
    const count = Number(await query(`SELECT count(*) FROM public.${table} WHERE deleted_at IS NULL;`));
    if (!Number.isSafeInteger(count) || count < 1) throw Error(`Empty or invalid ${table} snapshot`);
    const rows = [];
    let last = '';
    while (rows.length < count) {
      const cursor = last ? `AND id > '${last}'::uuid` : '';
      const result = await query(`SELECT coalesce(json_agg(p), '[]'::json) FROM (
        SELECT ${columns} FROM public.${table} WHERE deleted_at IS NULL ${cursor} ORDER BY id LIMIT 100
      ) p;`);
      let page;
      try { page = JSON.parse(result); } catch { throw Error(`Invalid or truncated ${table} page`); }
      if (!Array.isArray(page) || !page.length || page.length > 100) throw Error(`Incomplete ${table} page`);
      for (const row of page) {
        if (typeof row?.id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id) || row.id <= last) {
          throw Error(`Invalid or repeated ${table} ID`);
        }
        last = row.id;
        rows.push(row);
      }
    }
    if (rows.length !== count) throw Error(`Inconsistent ${table} count`);
    data[table] = rows;
  }
  return data;
}

// Only fields interpreted as formulas by these payload kinds. Never parse
// prose, arbitrary strings or UI labels found elsewhere in the catalog.
const formulaFields = new Map([
  ['damage', ['dice', 'amount']], ['healing', ['amount']], ['temp_hp', ['amount']],
  ['movement', ['distance']], ['set_value', ['formula']], ['resource', ['amount']],
  ['targeting_ward', ['dc']], ['illusion', ['investigation_dc']],
]);
function checkFormulas(mechanics, engine, issue) {
  const checked = new Set();
  function check(value, field) {
    if (typeof value !== 'string' || checked.has(value)) return;
    checked.add(value);
    let remaining = 10000;
    const ctx = {selfLevel:5, profBonus:3, spellcastingMod:3, characterSpeed:30, weaponMod:2,
      rng:() => { if (--remaining < 0) throw Error('Draw limit'); return 0.5; }};
    try {
      if (value.length > 2000) throw Error('Expression length limit');
      const result = engine.evaluate(value,ctx);
      if (typeof result === 'number' && !Number.isFinite(result)) throw Error('Non-finite result');
    } catch (error) {
      // Character variables, bound damage rolls and other runtime input can
      // only be checked in a scene with the appropriate grants.
      if (error instanceof engine.MissingVariableError) return;
      issue('formula_review', 'Проверьте формулу в поле ' + field + '. Тестовое вычисление не удалось.');
    }
  }
  function visit(value) {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!isRecord(value)) return;
    for (const field of formulaFields.get(value.kind) ?? []) check(value[field], value.kind + '.' + field);
    for (const child of Object.values(value)) visit(child);
  }
  check(mechanics.uses?.count, 'uses.count');
  if (Array.isArray(mechanics.activation?.cost)) {
    for (const entry of mechanics.activation.cost) check(entry?.amount, 'activation.cost.amount');
  }
  visit(mechanics.effects ?? mechanics.interactions);
}

function checkResources(mechanics, resources, engine, issue) {
  const uses = engine.usesFromMechanics(mechanics);
  if (mechanics.uses != null) {
    if (!uses) issue('invalid_uses', 'Не задано корректное количество зарядов.');
    const resource = resources.get(uses?.resource_id);
    if (!resource) issue('unknown_pool', 'У зарядов нет связанного ресурса в каталоге.');
    const recovery = engine.resolveActionUsesRecovery(mechanics);
    if (recovery.status === 'invalid') issue('invalid_recovery', 'Неверное правило восстановления зарядов.');
    if (recovery.status === 'legacy') {
      if (!uses?.per && !resource?.recharge) issue('missing_recovery', 'Не указан срок восстановления зарядов.');
      if (uses?.per && resource?.recharge && uses.per !== resource.recharge) {
        issue('recovery_mismatch', 'Периоды восстановления у действия и ресурса различаются.');
      }
    }
  }
  const cost = mechanics.activation?.cost;
  if (!Array.isArray(cost)) return;
  for (const entry of cost) {
    if (!isRecord(entry) || !entry.resource || contextual.has(entry.resource) || entry.resource === 'self_uses') continue;
    const key = engine.costKey(entry);
    if (!resources.has(key)) issue('unknown_resource', 'В стоимости указан ресурс, которого нет в справочнике.');
  }
}

function scenario(name, check) {
  try {
    if (check()) return {name, status: 'passed'};
  } catch { /* Do not include raw exception text from the engine in reports. */ }
  return {name, status: 'failed'};
}

// Test a depleted pool independently of character-specific passives and other
// grant sources. A deterministic minimum roll exercises bounded dice recovery.
export function restChecks(engine, mechanics, resources) {
  const uses = engine.usesFromMechanics(mechanics);
  const key = uses?.resource_id;
  const recharge = resources.get(key)?.recharge;
  if (!recharge || !Number.isSafeInteger(uses?.count) || uses.count < 1 || uses.by_level) return [];
  const maximum = uses.count;
  const policy = engine.resolveActionUsesRecovery(mechanics);
  if (policy.status === 'invalid' || (policy.status === 'legacy' && !['short_rest','long_rest','never'].includes(recharge))) return [];
  const recovery = policy.recovery;
  const short = recovery ? (recovery.short_rest.mode === 'fixed' ? Math.min(maximum,recovery.short_rest.amount) : 0)
    : recharge === 'short_rest' ? maximum : 0;
  const dice = recovery?.long_rest.mode === 'dice' ? recovery.long_rest.dice : null;
  const long = recharge === 'never' ? 0 : dice ? Math.min(maximum,Number(dice.split('d')[0])) : maximum;
  const initial = {...engine.freshFighterState(), inventory:[], resources:{[key]:0}, maxResources:{[key]:maximum}};
  const ctx = {...engine.FIGHTER_CTX, resourceRecharge:{[key]:recharge}, rng:() => 0,
    ...(recovery && {resourceRecovery:{[key]:recovery}})};
  function checkRest(rest, expected) {
    const restored = rest(structuredClone(initial), ctx);
    const full = rest({...structuredClone(initial), resources:{[key]:maximum}}, ctx);
    return !restored.restBenefitsDenied && !full.restBenefitsDenied
      && restored.state.resources[key] === expected && restored.state.maxResources[key] === maximum
      && full.state.resources[key] === maximum && full.state.maxResources[key] === maximum;
  }
  return [
    scenario('Короткий отдых при пустом и полном запасе зарядов', () => checkRest(engine.shortRest, short)),
    scenario('Долгий отдых при пустом и полном запасе зарядов' + (dice ? ' с минимальным броском' : ''),
      () => checkRest(engine.longRest, long)),
  ];
}

// Only static, fully resolved resource prices. Exclude costs needing an
// inventory, a choice, an amount formula or another piece of session state.
export function paymentChecks(engine, cost, resources) {
  if (!Array.isArray(cost) || !cost.length) return [];
  const totals = new Map();
  for (const entry of cost) {
    if (!isRecord(entry) || Object.keys(entry).some(k => !['resource', 'amount', 'level'].includes(k))) return [];
    const amount = entry.amount ?? 1;
    const key = engine.costKey(entry);
    if (contextual.has(entry.resource) || !resources.has(key) || !Number.isSafeInteger(amount) || amount <= 0) return [];
    const sum = (totals.get(key) ?? 0) + amount;
    if (!Number.isSafeInteger(sum)) return [];
    totals.set(key, sum);
  }
  const state = {resources: Object.fromEntries(totals), inventory: [], equipment: {}};
  return [
    scenario('Списание всей стоимости при точном запасе', () => {
      const initial = structuredClone(state);
      const {state: after, events} = engine.pay(initial, cost);
      return engine.canPay(initial, cost).ok && events.length === cost.length
        && [...totals].every(([key, amount]) => initial.resources[key] === amount && after.resources[key] === 0
          && events.filter(e => e.type === 'resource_spent' && e.resource === key).reduce((sum, e) => sum + e.amount, 0) === amount);
    }),
    scenario('Отказ без частичного списания при нехватке каждого ресурса', () =>
      [...totals].every(([key, amount]) => {
        const initial = structuredClone(state);
        initial.resources[key] = amount - 1;
        const before = JSON.stringify(initial);
        const check = engine.canPay(initial, cost);
        const result = engine.pay(initial, cost);
        return !check.ok && check.missing.includes(key) && !result.events.length
          && JSON.stringify(initial) === before && JSON.stringify(result.state) === before;
      })),
  ];
}

function inspect(type, entity, engine, context) {
  const {index, resources, duplicates} = context;
  const issues = collectReferenceIssues(type, entity, index);
  const issue = (code, message) => issues.push({code, message});
  const narrative = entity.is_narrative === true;
  const status = entity.support?.status;
  const recognized = engine.ENTITY_SUPPORT_STATUSES.includes(status) || knownLegacy.has(status);
  if (!recognized) issue('unknown_status', 'Отсутствует или неизвестен ручной статус.');
  const manualStatus = recognized ? engine.supportStatusOf(entity) : 'unknown';
  const manualLabel = recognized ? engine.supportStatusPresentation(manualStatus).label : 'Статус не указан';
  const coverage = typeof entity.support?.test_coverage?.scope === 'string' ? engine.testCoverageOf(entity) : null;
  if (entity.support?.test_coverage != null && !coverage) issue('invalid_coverage', 'Неполные данные о прежних проверках.');
  if (!entity.has_icon) issue('missing_icon', 'Не указан адрес иконки.');
  if (type === 'effects' && duplicates.has(entity.id)) {
    issue('duplicate_effect', 'У другого эффекта такое же название и идентичная механика. Проверьте назначение обоих эффектов.');
  }
  const mechanics = entity.mechanics;
  const empty = mechanics == null || (isRecord(mechanics) && !hasMechanics(entity));
  const mode = typeof mechanics?.activation?.mode === 'string' ? mechanics.activation.mode : null;
  let schema = 'empty', projection = 'not_applicable', scenarios = [];
  if (empty) {
    if ((type === 'actions' || type === 'spells') && !narrative && manualStatus !== 'narrative') {
      issue('empty_mechanics', 'Для действия или заклинания не задана механика.');
    }
  } else if (!isRecord(mechanics)) {
    schema = 'invalid';
    issue('invalid_mechanics', 'Неверный формат записи механики.');
  } else {
    const result = engine.validateMechanics(mechanics, {
      id: entity.card_number || entity.id, name: entity.name, kind: kinds[type],
    });
    schema = result.valid ? 'passed' : 'invalid';
    if (!result.valid) issue('invalid_schema', 'Проверка схемы выявила ошибки. ' + result.errors.slice(0, 3).join(' · '));
    checkResources(mechanics, resources, engine, issue);
    checkFormulas(mechanics, engine, issue);
    if (type === 'effects' && pureActionGrants(entity)) {
      issue('action_wrapper', 'Эффект только выдаёт действия. Проверьте, нужна ли промежуточная сущность.');
    }
    if (type === 'spells' || type === 'actions') {
      let action;
      try {
        // The character sheet materializes older targeting declarations before
        // compilation. Skipping this step reports valid legacy rows as broken.
        const adapted = engine.materializeCatalogActionMechanics(mechanics, entity.id, type === 'spells');
        action = engine.projectRuleAction({...entity, mechanics:adapted});
        projection = 'passed';
      } catch (error) {
        projection = 'failed';
        const reason = String(error.message);
        if (/targeting|area\./i.test(reason)) {
          issue('projection_failed', 'Не удалось подготовить цели или область действия из записи каталога.');
        } else if (/cost|uses/.test(reason)) {
          issue('projection_failed', 'Не удалось связать стоимость и заряды действия.');
        } else {
          issue('projection_failed', 'Не удалось подготовить действие из записи каталога без контекста персонажа.');
        }
      }
      if (action && result.valid && (mode === 'active' || mode === 'reaction')) {
        scenarios = paymentChecks(engine, action.mechanics.activation.cost, resources).map(s => ({...s, scope:'payment'}));
        if (scenarios.some(s => s.status === 'failed')) issue('payment_failed', 'Проверка списания ресурсов не прошла.');
        const rest = restChecks(engine, mechanics, resources);
        if (rest.some(s => s.status === 'failed')) issue('rest_failed', 'Проверка восстановления зарядов не прошла.');
        scenarios.push(...rest.map(s => ({...s, scope:'rest'})));
        if (type === 'spells') {
          const combat = spellChecks(engine, entity, action, resources, index);
          if (combat.some(s => s.status === 'failed')) issue('combat_scenario_failed', 'Ошибка в боевом сценарии заклинания.');
          scenarios.push(...combat.map(s => ({...s, scope:'combat'})));
        }
      }
    }
  }
  return {
    type, id:entity.id, name:entity.name, cardNumber:entity.card_number ?? '', level:entity.level ?? null,
    narrative, technical:entity.is_technical === true, templateOnly:entity.is_template === 'only_template',
    manualStatus, manualLabel, limitations: Array.isArray(entity.support?.limitations)
      ? entity.support.limitations.filter(text => typeof text === 'string') : [],
    schema, projection, mode, hasIcon:!!entity.has_icon, issues, scenarios,
    coverage:coverage ? {scope:coverage.scope, required:coverage.required, passed:coverage.passed} : null,
  };
}

export function auditCatalog(catalog, engine, {sha256, migrationBaseline, correction}) {
  const {resources, ...groups} = catalog;
  const seen = new Map(), duplicates = new Set();
  for (const entity of groups.effects.filter(hasMechanics)) {
    const key = sha256Canonical([entity.name.trim().toLowerCase(), entity.mechanics]);
    if (seen.has(key)) {
      duplicates.add(entity.id);
      duplicates.add(seen.get(key));
    } else seen.set(key, entity.id);
  }
  const byResource = new Map();
  for (const row of resources) {
    if (!row.resource_id || byResource.has(row.resource_id)) throw Error('Invalid or ambiguous catalog resource');
    byResource.set(row.resource_id, row);
  }
  const context = {index:buildCertificationIndex(groups), resources:byResource, duplicates};
  const rows = Object.keys(kinds).flatMap(type => groups[type].map(entity => inspect(type, entity, engine, context)));
  return {version:1, source:{sha256, migrationBaseline, ...(correction && {correction})}, rows};
}

async function main() {
  const {values} = parseArgs({options:{'catalog-snapshot':{type:'string'}, 'repair-spells':{type:'boolean'}}});
  const snapshot = values['catalog-snapshot'];
  if (!snapshot || !path.isAbsolute(snapshot)) throw Error('Expected --catalog-snapshot <absolute local pg_dump path>');
  const stack = await startTestStack({dbOnly:true});
  let catalog, source;
  try {
    source = await restoreCatalogSnapshot(stack.database, stack.registry, snapshot);
    if (values['repair-spells']) {
      const {repairScenarioSpells} = await import('./repair-scenario-spells.mjs');
      source = {...source, correction: await repairScenarioSpells(stack.database, stack.registry)};
    }
    catalog = await readCatalog(sql => stack.database.query(sql, stack.registry.runId, {sensitive:true}));
  } finally { await stack.cleanup(); }

  const folder = path.join(repositoryRoot, 'outputs', 'mechanics-audit');
  await mkdir(folder, {recursive:true});
  const directory = await mkdtemp(path.join(folder, 'audit-'));
  const engine = await loadEngine(stack.registry.directory);
  const report = auditCatalog(catalog, engine, source);
  const {renderMechanicsReport} = await import('./mechanics-report.mjs');
  await writeFile(path.join(directory, 'matrix.json'), JSON.stringify(report, null, 2) + '\n', {flag:'wx'});
  await writeFile(path.join(directory, 'index.html'), renderMechanicsReport(report), {flag:'wx'});
  const scenarios = report.rows.flatMap(row => row.scenarios);
  console.log(JSON.stringify({directory, entries:report.rows.length, flagged:report.rows.filter(row => row.issues.length).length,
    scenarios:scenarios.length, failed:scenarios.filter(s => s.status === 'failed').length}));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
