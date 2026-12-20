import assert from 'node:assert/strict';
import test, {before} from 'node:test';
import {mkdir, mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {repositoryRoot} from '../testing/runtime.mjs';
import {buildCertificationIndex} from './certification-hash.mjs';
import {loadEngine} from './mechanics-audit.mjs';
import {spellChecks} from './mechanics-scenarios.mjs';

let engine;
before(async () => {
  const parent = path.join(repositoryRoot, 'outputs', 'mechanics-audit-tests');
  await mkdir(parent, {recursive:true});
  engine = await loadEngine(await mkdtemp(path.join(parent, 'spells-')));
});

function spell(id, level, effect) {
  return {
    id, name:id, level, school:'evocation', card_number:'TEST-' + id,
    mechanics:{
      spell_class_list_ids:['CLASS-wizard'],
      activation:{mode:'active', cost:[{resource:'action'}, ...(level ? [{resource:'spell_slot', level, amount:1}] : [])]},
      targeting:{shape:'single', domain:'actor', actor_targets:true, min_targets:1, max_targets:1,
        range_ft:30, requires_line_of_sight:true, allowed_relations:['ally','enemy']},
      effects:[effect],
    },
  };
}

function check(entity, overrides = {}, dependencies = {}) {
  const saved = structuredClone(entity);
  const resources = new Map(['action','spell_slot_1','spell_slot_2','spell_slot_3','spell_slot_4'].map(id => [id, {}]));
  const index = buildCertificationIndex({spells:[entity], ...dependencies});
  const action = engine.projectRuleAction(entity);
  const checks = spellChecks({...engine, ...overrides}, entity, action, resources, index);
  assert.deepEqual(entity, saved);
  return checks;
}

function allPassed(results, expected) {
  assert.equal(results.length, expected);
  assert.deepEqual(results.filter(result => result.status !== 'passed'), []);
}

const savingThrow = {resolution:'save', who:'target', dc:'8 + prof + spellcasting', ability:'dex', on_success:[]};
const attack = {resolution:'attack_roll', attack_kind:'spell_ranged', ability:'spellcasting', vs:'ac'};
const damage = {kind:'damage', type:'cold', dice:'1d6', scaling:{per:'spell_slot_above', dice:'1d6'}};

test('saves resume from serialized events, handle half damage and reject duplicate commands', () => {
  const entity = spell('snow', 1, {...savingThrow, on_fail:[damage], on_success:[{...damage, on_success:'half'}]});
  const decisions = [];
  const checks = check(entity, {
    handleCommand(state, command, catalog, env) {
      const result = engine.handleCommand(state, command, catalog, env);
      if (command.type === 'ResolveDecision') decisions.push(result.code ?? result.status);
      return result;
    },
  });
  allPassed(checks, 4);
  assert.deepEqual(decisions, Array(4).fill(['accepted', 'DuplicateCommand']).flat());
  const broken = check(entity, {foldEvents:() => ({})});
  assert.equal(broken.filter(r => r.status === 'failed').length, 4);
});

test('critical hits double dice while retaining flat modifiers, and a wrong slot invalidates the run', () => {
  const entity = spell('icicle', 2, {...attack, on_hit:[{...damage, dice:'2d6 + spellcasting'}]});
  allPassed(check(entity), 4);
  const broken = check(entity, {
    handleCommand(state, command, catalog, env) {
      if (command.spell?.castLevel === 3) command.spell.castLevel = 2;
      return engine.handleCommand(state, command, catalog, env);
    },
  });
  assert.equal(broken.filter(r => r.status === 'failed' && r.name.includes('ячейка 3')).length, 2);
});

test('tiered cantrips exercise four character levels and reject excess targets', () => {
  const entity = spell('stones', 0, {...attack, on_hit:[{kind:'damage', type:'force', dice:'1d10'}]});
  Object.assign(entity.mechanics.targeting, {shape:'multiple', target_slots_by_character_level:{1:1,5:2,11:3,17:4}});
  const accepted = [], invalid = [];
  const checks = check(entity, {
    handleCommand(...args) {
      const result = engine.handleCommand(...args);
      if (result.code === 'InvalidTargets') invalid.push(args[1].targetIds.length);
      if (result.status === 'accepted') accepted.push(args[1].targetIds.length);
      return result;
    },
  });
  allPassed(checks, 8);
  assert.deepEqual(accepted, [1,1,2,2,3,3,4,4]);
  assert.deepEqual(invalid, [2,2,3,3,4,4,5,5]);
});

test('known parents authorize variants via the shared catalog adapter, not an extra direct grant', () => {
  const entity = spell('wave-blue', 1, {...attack, on_hit:[damage]});
  const parent = spell('wave', 1, {...attack, on_hit:[damage]});
  parent.mechanics.spell_variant_ids = [entity.id];
  entity.mechanics.variant_of_spell_id = parent.id;
  assert.deepEqual(check(parent), []);
  allPassed(check(entity, {}, {spells:[entity, parent]}), 4);
  assert.equal(check(entity).filter(r => r.status === 'failed').length, 4);
});

test('upcast effects must land on every chosen target and end when concentration changes', () => {
  const effect = {kind:'condition', op:'apply', value:'restrained', duration:{type:'rounds', amount:10}};
  const entity = spell('roots', 1, {...savingThrow, on_fail:[effect]});
  entity.concentration = true;
  entity.mechanics.targeting.additional_target_slots_per_spell_slot_above_base = 1;
  const failures = check(entity).filter(r => r.status === 'failed');
  assert.equal(failures.length, 2);
  assert.ok(failures.every(r => r.name.includes('концентрации')));
  effect.duration.concentration = true;
  allPassed(check(entity), 6);
  const modifier = {kind:'modifier', op:'add', value:10, applies_to:{roll:'speed'}, duration:effect.duration};
  entity.mechanics.effects = [{resolution:'auto', result:[modifier]}];
  assert.equal(check(entity).filter(r => r.status === 'failed').length, 2);
  entity.mechanics.effects[0].who = 'target';
  allPassed(check(entity), 4);
});

test('an owned summon leaves the board and initiative after replacement at both slot levels', () => {
  const entity = spell('guardian', 2, {resolution:'auto', result:[{kind:'narrative', description:'Призыв'}]});
  entity.concentration = true;
  Object.assign(entity.mechanics.targeting, {domain:'world', actor_targets:false, min_targets:0, max_targets:0, allowed_relations:[]});
  entity.mechanics.primitive = {
    type:'owned_summon', name:'Страж', size:1, duration:'concentration', speed_ft:30,
    hit_points:{base:24, per_spell_level:6, scale_from_level:2}, initiative:'immediately_after_owner',
    summon_key:'guardian', armor_class:{base:12, per_spell_level:1}, creature_type:'beast', replace_existing:true,
  };
  allPassed(check(entity), 4);
  const failures = check(entity, {reconcileOwnedSummons:scene => scene}).filter(r => r.status === 'failed');
  assert.equal(failures.length, 2);
});

test('unsupported use cases are skipped, but failures during supported casts are reported without raw data', () => {
  const entity = spell('lens', 1, {...attack, on_hit:[damage]});
  assert.deepEqual(check({...entity, is_narrative:true}), []);
  assert.deepEqual(check(spell('fork', 1, {...savingThrow, on_fail:[{kind:'choice'}]})), []);
  const errors = check(entity, {handleCommand() { throw Error('private data'); }});
  assert.equal(errors.filter(r => r.status === 'failed').length, 4);
  assert.doesNotMatch(JSON.stringify(errors), /private data/);
});
