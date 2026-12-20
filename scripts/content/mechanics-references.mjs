// The certification index contains UUIDs and card numbers. In particular it
// does not contain all aliases derived from name_en or local condition keys.
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const catalogNumber = /^(?:ACT|ACTION|SPELL|EFF|EFFECT|COND|RE|CARD)-[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const targets = {
  actions: ['action', 'действие', 'отсутствующее действие'],
  spells: ['spell', 'заклинание', 'отсутствующее заклинание'],
  effects: ['effect', 'эффект', 'отсутствующий эффект'],
  cards: ['card', 'предмет', 'отсутствующий предмет'],
};
const grants = new Map([
  ['grant_action', 'actions'], ['grant_spell', 'spells'], ['grant_effect', 'effects'], ['grant_item', 'cards'],
]);
// Like entity_reference_walk (migration 284), leave prose, local variables
// and formula bindings alone, even if they contain a catalog-looking key.
const ignored = new Set([
  'description', 'detailed_description', 'condition_description', 'upcast_description',
  'label', 'name', 'name_en', 'text', 'notes', 'prompt', 'flavor', 'reason', 'narrative',
  'support', 'references', 'referenced_by', 'formula', 'formula_bindings', 'event_formula_bindings',
]);

function related(value) {
  // Properties.Scan supports JSON-encoded text (cards) and PostgreSQL arrays.
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string') return [];
  const text = value.trim();
  if (text.startsWith('{') && text.endsWith('}')) {
    const keys = text.slice(1, -1).split(',').map(key => key.trim());
    if (!keys.every(key => /^(?:[a-zA-Z0-9_-]+|"[a-zA-Z0-9_-]+")$/.test(key))) return [];
    return keys.map(key => key.replaceAll('"', ''));
  }
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

export function collectReferenceIssues(type, entity, index) {
  const issues = new Map();
  const report = (code, message) => issues.set(message, {code, message});
  function resolve(target, ref, origin, exactId = false) {
    if (typeof ref !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(ref)) return;
    // GET by UUID searches only the primary key. A UUID-looking card number
    // on a different row must neither shadow it nor create a false ambiguity.
    const identity = uuid.test(ref);
    const key = identity && !exactId ? ref.toLowerCase() : ref;
    const matches = new Map();
    for (const row of index.byReference.get(key) ?? []) {
      if (row.type !== target) continue;
      if ((exactId || identity) && row.entity.id !== key) continue;
      matches.set(row.identity, row.entity);
    }
    if (matches.size === 1) return matches.values().next().value;
    const [kind, label, missing] = targets[target];
    if (matches.size > 1) {
      report('ambiguous_' + kind + '_reference', origin + ' неоднозначная ссылка на ' + label + '.');
    } else if (exactId || identity || catalogNumber.test(ref)) {
      report('missing_' + kind + '_reference', origin + ' ссылка на ' + missing + '.');
    }
  }
  function check(target, value, origin) {
    for (const ref of Array.isArray(value) ? value : [value]) resolve(target, ref, origin);
  }
  for (const target of ['actions', 'effects', 'cards']) {
    check(target, related(entity['related_' + target]), 'Среди связанных записей есть');
  }
  const m = entity.mechanics;
  if (!m || typeof m !== 'object') return [...issues.values()];

  // sheetCanonicalWorld compiles variants by exact ID and checks the backlink.
  // The reverse check also catches orphaned children hidden from the hotbar.
  if (type === 'actions' || type === 'spells') {
    const [kind] = targets[type];
    const parentKey = 'variant_of_' + kind + '_id';
    const childrenKey = kind + '_variant_ids';
    const invalid = 'invalid_' + kind + '_variant';
    for (const ref of Array.isArray(m[childrenKey]) ? m[childrenKey] : []) {
      const child = resolve(type, ref, 'В списке вариантов есть', true);
      if (child && child.id === entity.id) {
        report(invalid, 'Запись указана как собственный вариант.');
      } else if (child && child.mechanics?.[parentKey] !== entity.id) {
        report(invalid, 'Вариант не ссылается на исходную запись.');
      }
      if (type === 'spells' && Number.isInteger(entity.level) && Number.isInteger(child?.level) && child.level !== entity.level) {
        report(invalid, 'Круг варианта не совпадает с кругом исходного заклинания.');
      }
    }
    const parent = resolve(type, m[parentKey], 'В поле исходной записи варианта есть', true);
    const children = parent?.mechanics?.[childrenKey];
    if (parent && parent.id === entity.id) {
      report(invalid, 'Запись указана как собственный вариант.');
    } else if (parent && (!Array.isArray(children) || !children.includes(entity.id))) {
      report(invalid, 'Исходная запись не включает этот вариант.');
    }
  }

  check('actions', m.requires_runtime_action_grant, 'В условии временного действия есть');
  check('cards', m.requires_item_source, 'В источнике способности есть');
  check('cards', m.requires_any_item_source, 'В источниках способности есть');
  check('effects', m.weapon_profile?.mastery_effect_id, 'В мастерстве оружия есть');
  check('cards', m.weapon_profile?.ammo?.card_id, 'В боеприпасах есть');
  if (m.primitive?.type === 'item_tool' || m.primitive?.type === 'item_light') {
    const policy = m.primitive.policy;
    for (const key of ['item_card_id', 'key_item_card_id', 'requires_fuel_card_id']) {
      check('cards', policy?.[key], 'В правилах использования предмета есть');
    }
    for (const key of ['granted_action_refs', 'entry_action_ref', 'exit_action_ref']) {
      check('actions', policy?.[key], 'В действиях предмета есть');
    }
  }
  // Grants can occur in choices, hit/save branches and nested timed effects.
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    const grant = grants.get(node.kind);
    if (grant) {
      check(grant, node.value, 'В правилах выдачи есть');
      check(grant, node.values, 'В правилах выдачи есть');
    }
    if (node.kind === 'add_item') check('cards', node.card_id, 'В правилах выдачи есть');
    if (node.kind === 'item_owned_actor') {
      check('cards', node.item_card_id, 'В правилах призыва предметом есть');
      check('actions', node.action_ref, 'В правилах призыва предметом есть');
    }
    if (node.kind === 'life_policy') check('spells', node.resurrection_spell_refs, 'В правилах воскрешения есть');
    if (['spell_projectiles', 'spell_effect_share', 'damage_type_policy'].includes(node.kind)) {
      check('spells', node.spell_refs, 'В списке затрагиваемых заклинаний есть');
    }
    if (node.resource === 'item') check('cards', node.card_id, 'В стоимости есть');
    check('cards', node.requires_held_item, 'В требованиях к предмету в руке есть');
    check('cards', node.requires_equipped_item_id, 'В требованиях к экипировке есть');
    for (const [key, child] of Object.entries(node)) if (!ignored.has(key)) visit(child);
  }
  visit(m);
  return [...issues.values()];
}
