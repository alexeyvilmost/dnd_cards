import assert from 'node:assert/strict';
import test from 'node:test';
import {startTestStack} from '../testing/stack.mjs';
import {impactSQL} from './saved-combat-impact.mjs';

test('saved combat report compares inline and owner-scoped catalogs without exposing private state', async t => {
  const stack = await startTestStack({dbOnly: true});
  t.after(() => stack.cleanup());
  const query = sql => stack.database.query(sql, stack.registry.runId, {sensitive:true});
  const id = '10000000-0000-4000-8000-000000000001';
  const catalog = JSON.stringify({schemaVersion:1,entities:{
    card:[{id,mechanics:{roll:1},name:'private-name'}],
    effect:[{id,mechanics:null,repeatable:true}],
    action:[{id,mechanics:{roll:1}}],
    other:[{}],
  }});
  const columns = {
    cards:'mechanics jsonb', effects:'mechanics jsonb, repeatable bool', actions:'mechanics jsonb, is_narrative bool',
    spells:'mechanics jsonb, level int, school text, ritual bool, concentration bool, component_verbal bool, component_somatic bool, component_material bool, is_narrative bool',
    resources:'resource_id text, category text, recharge text',
    classes:'hit_die text, level_progression jsonb, resources jsonb, related_effects jsonb, related_actions jsonb, is_subclass bool, subclass_level int, parent_class_id uuid',
    races:'creature_type text, speed int, darkvision int, level_progression jsonb, related_effects jsonb, related_actions jsonb, is_subrace bool, parent_race_id uuid',
    feats:'category text, ability_increase jsonb, related_effects jsonb, related_actions jsonb, repeatable bool',
    backgrounds:'ability_scores jsonb, origin_feat text, skill_proficiencies jsonb, tool_proficiency text',
  };
  await query(`
    ${Object.entries(columns).map(([name,schema]) => `CREATE TABLE ${name} (id uuid PRIMARY KEY, deleted_at timestamp, ${schema});`).join('\n')}
    INSERT INTO cards VALUES ('${id}', null, '{"roll":1}');
    INSERT INTO effects VALUES ('${id}', now(), null, true);
    INSERT INTO actions VALUES ('${id}', null, '{"roll":1}', false);
    CREATE TABLE frozen_combat_catalogs (content_hash text, user_id int, artifact_hash text, payload jsonb);
    INSERT INTO frozen_combat_catalogs VALUES ('ref', 2, 'v1', '${catalog}');
    CREATE TABLE roguelike_runs (id int, user_id int, combat_catalog jsonb, combat_catalog_ref text,
      phase text DEFAULT 'combat', status text DEFAULT 'active', deleted_at timestamp,
      combat_envelope jsonb DEFAULT '{"artifactHash":"v1"}');
    INSERT INTO roguelike_runs(id,user_id,combat_catalog,combat_catalog_ref)
      VALUES (1,1,'${catalog}',null),(2,2,'{}','ref'),(3,3,'{}','ref'),(4,4,'{"schemaVersion":2}',null);
    INSERT INTO roguelike_runs(id,user_id,combat_catalog,phase) VALUES (5,1,'${catalog}','camp');
  `);
  const sql = impactSQL();
  assert.match(sql,/BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/);
  const raw = await query(sql);
  assert.ok(!raw.includes(id) && !raw.includes('private-name'));
  const summary = JSON.parse(raw);
  assert.deepEqual(summary, {version:1,saved:4,unsupported:2,different:2,uncheckedEntries:2,groups:[
    {kind:'action',verdict:'incomplete',entries:2,combats:2},
    {kind:'card',verdict:'same',entries:2,combats:2},
    {kind:'effect',verdict:'missing',entries:2,combats:2},
  ]});
  await query(`UPDATE cards SET mechanics='{"roll":2}'; UPDATE effects SET deleted_at=NULL;`);
  const changed = JSON.parse(await query(sql));
  assert.equal(changed.groups[1].verdict,'changed');
  assert.equal(changed.groups[2].verdict,'same');
  await query(`UPDATE cards SET mechanics='{"roll":1}';`);
  assert.equal(JSON.parse(await query(sql)).different, 0);
});
