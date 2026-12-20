import test, {before} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir, mkdtemp} from 'node:fs/promises';
import {repositoryRoot} from '../testing/runtime.mjs';
import {auditCatalog, loadEngine, paymentChecks, readCatalog, restChecks} from './mechanics-audit.mjs';

let engine;
before(async () => {
  const parent = path.join(repositoryRoot, 'outputs', 'mechanics-audit-tests');
  await mkdir(parent, {recursive:true});
  engine = await loadEngine(await mkdtemp(path.join(parent, 'engine-')));
});

const source = {sha256:'abc', migrationBaseline:'demo', snapshotName:'private.dump'};
function example() {
  const actions = ['north','south'].map(id => ({
    id, card_number:'ACT-' + id, name:id, has_icon:true,
    support:{status:'not_tested', note:'private review', reviewed_by:'private name'},
    mechanics:{
      targeting:{shape:'single', domain:'actor', actor_targets:true, allowed_relations:['ally'],
        min_targets:1, max_targets:1, range_ft:5, requires_line_of_sight:true},
      activation:{mode:'active', cost:[{resource:'self_uses'}, {resource:'action'}]},
      uses:{count:2, per:'short_rest', resource_id:'uses_' + id},
      effects:[{resolution:'auto', result:[{kind:'grant_action', value:'ACT-south'}]}],
    },
  }));
  return {
    actions, spells:[], effects:[], cards:[],
    resources:[{resource_id:'action'}, ...actions.map(row => ({resource_id:'uses_' + row.id, recharge:'short_rest'}))],
  };
}

test('two unrelated pools execute both cost paths without promoting review status or leaking metadata', () => {
  const catalog = example();
  const saved = structuredClone(catalog);
  const report = auditCatalog(catalog, engine, source);
  assert.deepEqual(catalog,saved);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.equal(report.rows.length,2);
  for (const row of report.rows) {
    assert.equal(row.manualStatus, 'not_tested');
    assert.equal(row.schema,'passed');
    assert.equal(row.projection,'passed');
    assert.deepEqual(row.issues, []);
    assert.deepEqual(row.scenarios.map(s => s.status), ['passed','passed','passed','passed']);
  }
});

test('rest runs cover short, long, bounded dice, exhausted one-use items and skip formula-dependent pools', () => {
  for (const recharge of ['never','short_rest','long_rest','day']) {
    const uses = {resource_id:'uses_generic', count:5, per:recharge};
    const resources = new Map([[uses.resource_id,{recharge}]]);
    if (recharge === 'day') uses.recovery = {long_rest:{mode:'dice',dice:'2d4'},short_rest:{mode:'fixed',amount:2}};
    assert.deepEqual(restChecks(engine,{uses},resources).map(s => s.status), ['passed','passed']);
    assert.deepEqual(restChecks(engine,{uses:{...uses,count:'@level'}},resources), []);
  }
});

test('older targeting declarations go through the same compatibility adapter as the character sheet', () => {
  const catalog = example();
  catalog.actions[0].mechanics.targeting = {shape:'self', domain:'actor', actor_targets:false, allowed_relations:['self']};
  assert.throws(() => engine.projectRuleAction(catalog.actions[0]), /missing explicit/);
  assert.equal(auditCatalog(catalog,engine,source).rows[0].projection, 'passed');
});

test('typed formula fields use the real evaluator without reading prose or rejecting an unbound variable', () => {
  const catalog = example();
  catalog.actions[0].mechanics.effects[0].result = [
    {kind:'healing',amount:'2d8+spellcasting'}, {kind:'damage',amount:'1d6+'},
  ];
  catalog.actions[1].mechanics.effects[0].result = [
    {kind:'healing',amount:'spellcasting + missing_variable'}, {kind:'narrative',text:'1d6+'},
  ];
  const [a,b] = auditCatalog(catalog,engine,source).rows;
  assert.equal(a.issues.filter(i => i.code === 'formula_review').length,1);
  assert.ok(!b.issues.some(i => i.code === 'formula_review'));
});

test('missing target data, bad recovery and absent pools remain visible independently', () => {
  const catalog = example();
  delete catalog.actions[0].mechanics.targeting;
  assert.equal(auditCatalog(catalog,engine,source).rows[0].projection, 'passed');
  catalog.actions[0].mechanics.effects[0].result[0].who = 'target';
  catalog.actions[0].mechanics.uses.recovery = {};
  catalog.resources.pop();
  const [a,b] = auditCatalog(catalog,engine,source).rows;
  assert.equal(a.projection,'failed');
  assert.ok(a.issues.some(i => i.code === 'invalid_recovery'));
  assert.ok(b.issues.some(i => i.code === 'unknown_pool'));
  assert.deepEqual(a.scenarios,[]);
  assert.deepEqual(b.scenarios,[]);
});

test('empty narrative content, templates and duplicate passive definitions are distinct findings', () => {
  const catalog = example();
  catalog.spells.push({id:'s', level:0, name:'Story', is_narrative:true, mechanics:{}, support:{status:'narrative'}});
  catalog.cards.push({id:'s', name:'Template', is_template:'only_template', support:{status:'bad'}});
  catalog.effects = ['one','two'].map(id => ({
    id, name:'Common', is_technical:true, support:{status:'verified_partial', limitations:['Только в бою']},
    mechanics:{activation:{mode:'passive'}, effects:[{resolution:'auto', result:[{kind:'grant_action', value:'ACT-south'}]}]},
  }));
  const rows = auditCatalog(catalog, engine, source).rows;
  assert.equal(rows.length,6);
  assert.equal(rows[0].schema,'empty');
  assert.equal(rows[0].level,0);
  assert.ok(!rows[0].issues.some(i => i.code === 'empty_mechanics'));
  assert.ok(rows.at(-1).templateOnly);
  assert.equal(rows.at(-1).manualStatus,'unknown');
  for (const row of rows.filter(r => r.type === 'effects')) {
    assert.deepEqual(row.limitations,['Только в бою']);
    assert.ok(row.technical);
    assert.ok(row.issues.some(i => i.code === 'duplicate_effect'));
    assert.ok(row.issues.some(i => i.code === 'action_wrapper'));
  }
});

test('combined costs spend exactly once per entry and detect a broken non-atomic refusal', () => {
  const resources = new Set(['spell_slot_2', 'action']);
  const cost = [{resource:'action'}, {resource:'spell_slot',level:2}, {resource:'action',amount:2}];
  assert.deepEqual(paymentChecks(engine,cost,resources).map(s => s.status),['passed','passed']);
  const broken = {...engine, pay(state,price) {
    if (!engine.canPay(state,price).ok) return {state, events:[{}]};
    return engine.pay(state,price);
  }};
  assert.deepEqual(paymentChecks(broken,cost,resources).map(s => s.status), ['passed','failed']);
  for (const entry of [{resource:'item'}, {resource:'action', amount:'@level'}, {resource:'unknown'}]) {
    assert.deepEqual(paymentChecks(engine,[entry],resources), []);
  }
});

test('no partial reports from repeated rows, incomplete pages or empty snapshots', async () => {
  const first = {id:'00000000-0000-4000-8000-000000000001'};
  for (const second of ['[]',JSON.stringify([first]),'[{"bad"']) {
    const pages = ['2',JSON.stringify([first]),second];
    await assert.rejects(readCatalog(async () => pages.shift()),/repeated|Incomplete|truncated/);
  }
  await assert.rejects(readCatalog(async () => '0'),/Empty/);
});
