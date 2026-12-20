import assert from 'node:assert/strict';
import test from 'node:test';
import {buildCertificationIndex} from './certification-hash.mjs';
import {collectReferenceIssues} from './mechanics-references.mjs';

const id = n => '12345678-9abc-4def-8123-' + String(n).padStart(12, '0');
const catalog = {
  actions: [{id:id(1), card_number:'ACT-action'}],
  effects: [{id:id(2), card_number:'EFFECT-passive'}],
  spells: [{id:id(3), card_number:'SPELL-1234'}],
  cards: [{id:id(4), card_number:'CARD-1234'}],
};
const index = buildCertificationIndex(catalog);
const codes = issues => issues.map(issue => issue.code).sort();

test('related properties support text[] and legacy card text without exposing the original field', () => {
  const valid = {
    related_actions: JSON.stringify([id(1)]),
    related_effects: '{"EFFECT-passive", ' + id(2) + '}',
    related_cards: [id(4), 'CARD-1234'],
  };
  assert.deepEqual(collectReferenceIssues('cards', valid, index), []);
  const invalid = {
    related_actions: [id(2)],
    related_effects: JSON.stringify(['EFFECT-private-canary']),
    related_cards: '{"CARD-private-canary"}',
  };
  const result = collectReferenceIssues('effects', invalid, index);
  assert.deepEqual(codes(result), ['missing_action_reference', 'missing_card_reference', 'missing_effect_reference']);
  assert.doesNotMatch(JSON.stringify(result), /private-canary|12345678/);
  assert.ok(result.every(row => /^[А-ЯЁ]/.test(row.message)));
});

test('matches are scoped to one type and count distinct identities, not repeated index entries', () => {
  const duplicate = buildCertificationIndex({
    actions: [...catalog.actions, {id:id(5), card_number:'ACT-action'}, {id:id(6), card_number:id(6)}],
    spells: [{id:id(7), card_number:'ACT-action'}],
    cards: [{id:id(8), card_number:'ACT-action'}],
  });
  const entity = {related_cards:['ACT-action'], related_actions:[id(6), 'ACT-action', 'ACT-action']};
  assert.deepEqual(codes(collectReferenceIssues('effects', entity, duplicate)), ['ambiguous_action_reference']);
  assert.deepEqual(collectReferenceIssues('cards', {related_actions:[id(1), id(6)]}, duplicate), []);
});

test('a UUID-looking card number never shadows a real primary key or resolves a missing one', () => {
  const lookup = buildCertificationIndex({
    actions: [...catalog.actions, {id:id(2), card_number:id(1)}, {id:id(3), card_number:id(9)}],
  });
  assert.deepEqual(collectReferenceIssues('cards', {related_actions:[id(1).toUpperCase()]}, lookup), []);
  assert.deepEqual(codes(collectReferenceIssues('cards', {related_actions:[id(9)]}, lookup)), ['missing_action_reference']);
});

test('resolves grants inside choices and saving throw branches including both value and values', () => {
  const grants = [
    {kind:'grant_action', values:['ACT-action', id(1)]},
    {kind:'grant_effect', value:'EFFECT-passive'},
    {kind:'grant_spell', value:id(3)},
    {kind:'add_item', card_id:'CARD-1234'},
  ];
  const entity = {mechanics:{effects:[{on_fail:[{kind:'choice', options:{items:[{grants}]}}]}]}};
  assert.deepEqual(collectReferenceIssues('spells', entity, index), []);
  grants[0].values.push('ACT-missing');
  grants[1].values = ['COND-missing'];
  grants[2].value = 'SPELL-9999';
  grants[3].card_id = id(8);
  assert.deepEqual(codes(collectReferenceIssues('spells', entity, index)), [
    'missing_action_reference', 'missing_card_reference', 'missing_effect_reference', 'missing_spell_reference',
  ]);
});

test('local identifiers, formula bindings, runtime aliases and arbitrary text are not catalog references', () => {
  const unbound = {kind:'grant_action', value:'ACT-missing'};
  const entity = {related_actions:'not JSON', mechanics:{
    activation:{cost:[{resource:'self_item'}, {resource:'equipped_weapon_ammo'}, {resource:'item', card_id:'$item.id'}]},
    references:[unbound], formula_bindings:{effect_id:'EFFECT-missing', action:unbound},
    effects:[{result:[
      {kind:'grant_spell', value:'misty_step'}, {kind:'grant_effect', value:'prone'},
      {kind:'grant_action', value:'ACT-{choice}'}, {kind:'grant_action', value:'ACT-main@condition'},
      {kind:'narrative', text:'EFFECT-missing'}, {kind:'remove_effect', instance_id:id(9)},
      {kind:'damage', value:'SPELL-9999', card_id:id(9)}, {kind:'grant_feat', value:id(9)},
    ]}],
  }};
  assert.deepEqual(collectReferenceIssues('cards', entity, index), []);
  assert.deepEqual(collectReferenceIssues('actions', {mechanics:null, related_cards:null}, index), []);
});

test('typed item dependencies check payment, item sources, mastery, ammo and tool use', () => {
  const m = {
    activation:{cost:[{resource:'item', card_id:id(4)}]},
    requires_item_source:id(4), requires_any_item_source:['CARD-1234'], requires_runtime_action_grant:['ACT-action'],
    weapon_profile:{mastery_effect_id:id(2), ammo:{card_id:id(4)}},
    primitive:{type:'item_tool', policy:{item_card_id:id(4), entry_action_ref:id(1)}},
    effects:[{result:[{kind:'item_owned_actor', action_ref:'ACT-action', item_card_id:id(4)}]}],
  };
  assert.deepEqual(collectReferenceIssues('actions', {mechanics:m}, index), []);
  m.activation.cost[0].card_id = id(9);
  m.weapon_profile.mastery_effect_id = id(9);
  m.weapon_profile.ammo.card_id = id(9);
  m.requires_item_source = id(9);
  m.primitive.policy.entry_action_ref = id(9);
  assert.deepEqual(codes(collectReferenceIssues('actions', {mechanics:m}, index)), [
    'missing_action_reference', 'missing_card_reference', 'missing_card_reference', 'missing_card_reference', 'missing_effect_reference',
  ]);
});

test('item effects and lights use typed policy references without treating generic action filters as links', () => {
  const m = {
    primitive:{type:'item_light', policy:{item_card_id:id(4), granted_action_refs:[id(1)], requires_fuel_card_id:id(4)}},
    effects:[{result:[
      {kind:'spell_projectiles', spell_refs:['SPELL-1234']},
      {kind:'life_policy', resurrection_spell_refs:[id(3)]},
      {kind:'action_target_limit', action_refs:[id(3)]},
    ]}],
  };
  assert.deepEqual(collectReferenceIssues('cards', {mechanics:m}, index), []);
  m.primitive.policy.requires_fuel_card_id = id(8);
  m.primitive.policy.granted_action_refs.push(id(9));
  m.effects[0].result[0].spell_refs.push(id(7));
  m.effects[0].result[1].resurrection_spell_refs.push(id(6));
  assert.deepEqual(codes(collectReferenceIssues('cards', {mechanics:m}, index)), [
    'missing_action_reference', 'missing_card_reference', 'missing_spell_reference', 'missing_spell_reference',
  ]);
});

for (const kind of ['action','spell']) {
  test(kind + ' variants require exact IDs and reciprocal links in the same collection', () => {
    const type = kind + 's', other = kind === 'action' ? 'spells' : 'actions';
    const list = kind + '_variant_ids', backlink = 'variant_of_' + kind + '_id';
    const parent = {id:id(1), level:1, mechanics:{[list]:[id(2)]}};
    const child = {id:id(2), level:1, card_number:'alias', mechanics:{[backlink]:id(1)}};
    const lookup = buildCertificationIndex({[type]:[parent,child], [other]:[{id:id(3)}]});
    const inspect = row => codes(collectReferenceIssues(type, row, lookup));
    assert.deepEqual(inspect(parent), []);
    assert.deepEqual(inspect(child), []);
    if (kind === 'spell') {
      child.level = 2;
      assert.deepEqual(inspect(parent), ['invalid_spell_variant']);
      child.level = 1;
    }
    child.mechanics[backlink] = id(3);
    assert.deepEqual(inspect(parent), ['invalid_' + kind + '_variant']);
    assert.deepEqual(inspect(child), ['missing_' + kind + '_reference']);
    child.mechanics[backlink] = id(1);
    parent.mechanics[list] = ['alias'];
    assert.deepEqual(inspect(child), ['invalid_' + kind + '_variant']);
    assert.deepEqual(inspect(parent), ['missing_' + kind + '_reference']);
    parent.mechanics[list] = [id(1)];
    assert.deepEqual(inspect(parent), ['invalid_' + kind + '_variant']);
  });
}
