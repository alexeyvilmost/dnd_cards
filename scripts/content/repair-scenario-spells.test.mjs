import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {repairScenarioSpells} from './repair-scenario-spells.mjs';

const runId = 'test_' + '1'.repeat(24);
const dsn = 'postgresql://test_runner@127.0.0.1:5789/' + runId + '?sslmode=disable';
const registry = {runId, ports:{database:5789}};

test('a different PostgreSQL endpoint or a missing runner marker cannot receive the correction', async () => {
  const calls = [];
  const query = async sql => { calls.push(sql); return 'other'; };
  await assert.rejects(repairScenarioSpells({dsn:dsn.replace('5789', '5432'), query}, registry), /disposable/);
  assert.equal(calls.length, 0);
  await assert.rejects(repairScenarioSpells({dsn, query}, registry), /runner-owned/);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^SELECT .*test_run_ownership/);
});

test('each reviewed spell has a unique key, two distinct full hashes and only targeted edits', () => {
  const rows = JSON.parse(readFileSync(new URL('../../backend/migrations/data/scenario-spells-repair.json', import.meta.url), 'utf8'));
  assert.equal(rows.length, 8);
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
  assert.equal(new Set(rows.map(r => r.card_number)).size, rows.length);
  for (const {before, after, edits} of rows) {
    assert.match(before, /^[a-f0-9]{64}$/);
    assert.match(after, /^[a-f0-9]{64}$/);
    assert.notEqual(before, after);
    assert.ok(edits.length > 0);
    for (const {path, value} of edits) {
      if (path === 'effects,0,who') assert.equal(value, 'target');
      else {
        assert.match(path, /^effects,0,on_fail,[01],duration,concentration$/);
        assert.equal(value, true);
      }
    }
  }
});

test('a rejected preimage or missing result from the isolated transaction never reports success', async () => {
  for (const output of ['rejected', '', '9', '8\n8']) {
    let calls = 0;
    async function query(sql, name, options) {
      assert.equal(name, runId);
      assert.equal(options.sensitive, true);
      if (++calls === 1) return runId + ':' + runId;
      if (output === 'rejected') throw Error('preimage changed');
      return output;
    }
    await assert.rejects(repairScenarioSpells({dsn,query}, registry), /preimage|Missing scenario/);
    assert.equal(calls, 2);
  }
});
