import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rollout } from '../scripts/rollout.mjs';

const commit = 'a'.repeat(40), digest = 'ghcr.io/alexeyvilmost/dnd_cards/campaigns@sha256:' + 'b'.repeat(64);
const hash = 'c'.repeat(64), revision = 'org.opencontainers.image.revision', role = 'ru.bagofholding.campaigns.role';
const parse = path => JSON.parse(readFileSync(path, 'utf8'));

// Model Docker's inspect shapes and bind mounts. The real backup CLI, SQLite
// WAL recovery, media and checksums are exercised independently in backup.test.
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'campaign-rollout-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const main = join(root, 'active.json'), home = join(root, 'campaign-service');
  const history = id => join(home, 'history', id), active = join(home, 'active.json');
  writeFileSync(main, JSON.stringify({ status: 'active', manifest: { releaseCommit: commit } }));
  const prefix = 'qa-campaigns', network = 'qa-edge', backend = 'qa-backend', bindRoot = '/qa-host';
  const containers = new Map(), calls = [];
  const api = { Name: '/' + backend, Id: 'f'.repeat(64), State: { Running: true, Health: { Status: 'healthy' } },
    NetworkSettings: { Networks: { [network]: { Aliases: ['backend'] } } } };
  const image = { Id: 'sha256:' + 'd'.repeat(64), Config: { User: 'node', Healthcheck: { Test: ['CMD'] }, Labels: { [revision]: commit } } };
  let serial = 0;
  const options = { root, bindRoot, network, backend, prefix, image: 'qa-image:test', testMount: true, attempts: 1,
    freeSpace: () => 10 * 1024 ** 3, docker };
  const invoke = (id = '1', command = 'deploy') => rollout([command, commit, digest, id], options);
  const f = { root, active, main, history, invoke, api, image, options, containers, calls };
  function docker(args) {
    calls.push(args);
    const [cmd, sub, target] = args;
    const value = flag => args[args.indexOf(flag) + 1];
    const all = flag => args.flatMap((arg, i) => arg === flag ? [args[i + 1]] : []);
    const rows = row => JSON.stringify([row]);
    if (cmd === 'image' && sub === 'inspect') return rows(image);
    if (cmd === 'container' && target === '--format') return args.slice(4).map(id => JSON.stringify(containers.get(id)?.Mounts ?? [])).join('\n');
    if (cmd === 'container' && sub === 'inspect') return rows(target === backend ? api : containers.get(target));
    if (cmd === 'network' && sub === 'inspect') {
      const peers = { [api.Id]: {} };
      for (const [id, state] of containers) if (state.State.Running && state.NetworkSettings.Networks[network]) peers[id] = {};
      return rows({ Name: network, Containers: peers });
    }
    if (cmd === 'ps' && sub === '-q') return [api.Id, ...[...containers.keys()].filter(id => containers.get(id).State.Running)].join('\n');
    if (cmd === 'ps') return [...containers.keys()].filter(id => containers.get(id).Name.startsWith('/' + prefix)).join('\n');
    const mounts = all('--mount').map(arg => {
      const [, src, dst, ro] = arg.split(',');
      return { Type: 'bind', Source: src.slice(4), Destination: dst.slice(4), RW: !ro };
    });
    if (cmd === 'create') {
      const Id = (++serial).toString(16).padStart(64, '0');
      const Labels = { ...image.Config.Labels, ...Object.fromEntries(all('--label').map(arg => arg.split('='))) };
      containers.set(Id, { Id, Name: '/' + value('--name'), Image: image.Id, Mounts: mounts,
        Config: { Labels, Image: args.at(-2), User: value('--user'), Hostname: value('--hostname'), Env: all('--env') },
        State: { Running: false, Health: { Status: 'healthy' } },
        HostConfig: { NetworkMode: value('--network'), RestartPolicy: { Name: value('--restart') } },
        NetworkSettings: { Networks: { [value('--network')]: { Aliases: all('--network-alias') } } } });
      return Id;
    }
    if (cmd === 'start') {
      const state = containers.get(sub);
      if (f.rejectStart && state.Config.Labels[role] === 'live' && state.Config.Labels['ru.bagofholding.campaigns.run'] === f.rejectStart) {
        state.NetworkSettings.Networks = {};
        throw Error('start failed');
      }
      state.State.Running = true;
      return sub;
    }
    if (cmd === 'stop') { containers.get(args.at(-1)).State.Running = false; return args.at(-1); }
    if (cmd === 'rm') {
      assert.equal(containers.get(sub).State.Running, false);
      containers.delete(sub);
      return sub;
    }
    if (cmd === 'exec') {
      const state = containers.get(sub);
      assert.equal(state.State.Running, true);
      const rejected = f.rejectProbe === state.Config.Labels[role] && f.rejectId === state.Config.Labels['ru.bagofholding.campaigns.run'];
      return JSON.stringify({ status: 'ok', http: 200, service: 'campaigns', schema: state.Config.Labels['ru.bagofholding.campaigns.run'] === f.legacyRun ? 3 : 4, database: 'ok',
        enabled: state.Config.Env.includes('CAMPAIGNS_ENABLED=1'), anonymous: rejected ? 200 : 401 });
    }
    if (cmd === 'run') {
      const command = value('/app/backup.mjs');
      assert.equal(value('--network'), 'none');
      assert.equal(mounts[0].RW, false);
      assert.equal(value('--source'), '/data');
      if (command === 'create') assert.ok(args.includes('--offline'));
      else assert.equal(value('--sha256'), hash);
      if (command !== 'verify') {
        assert.equal(mounts[1].Destination, '/work');
        const path = join(root, mounts[1].Source.slice(bindRoot.length), value('--destination').slice('/work/'.length));
        mkdirSync(path);
        writeFileSync(join(path, 'campaigns.sqlite'), 'mock database');
      }
      return JSON.stringify({ ok: true, command, sha256: command === f.rejectHash ? 'e'.repeat(64) : hash,
        counts: { campaigns: 1, files: 2, shares: 0, rolls: 0, versions: 0 }, schema: 3, entries: 2 });
    }
    assert.fail('Unexpected docker command: ' + cmd);
  }
  return f;
}

test('a later main revision permits verification only, never installation from the previous source', async t => {
  const f = fixture(t);
  const first = await f.invoke();
  writeFileSync(f.main, JSON.stringify({ status: 'active', manifest: { releaseCommit: '1'.repeat(40) } }));
  assert.equal((await f.invoke('1', 'verify')).containerId, first.containerId);
  await assert.rejects(f.invoke('2'), /Main release/);
  await assert.rejects(f.invoke('2', 'verify'), /No active campaigns/);
  writeFileSync(f.main, JSON.stringify({ status: 'active', manifest: {} }));
  await assert.rejects(f.invoke('1', 'verify'), /Main release/);
  assert.equal(parse(f.active).containerId, first.containerId);
});

test('a failed storage preparation leaves a recorded failure and permits a fresh attempt', async t => {
  const f = fixture(t);
  Object.defineProperty(f.options, 'testMount', {configurable: true, get() {
    if (existsSync(join(f.history('1'), 'storage'))) throw Error('cannot assign storage owner');
    return true;
  }});
  await assert.rejects(f.invoke(), /cannot assign storage owner/);
  Object.defineProperty(f.options, 'testMount', {value: true});
  assert.equal(parse(join(f.history('1'), 'failure.json')).rollback, 'not-needed');
  assert.equal(existsSync(f.active), false);
  assert.equal((await f.invoke('2')).deploymentId, '2');
});

test('bootstrap, verify, idempotent retry and upgrades retain each live directory and backup', async t => {
  const f = fixture(t), original = readFileSync(f.main);
  const first = await f.invoke();
  const active = parse(f.active);
  assert.equal(first.containerId, active.containerId);
  assert.equal(first.restoreDrill, 'passed');
  assert.equal(first.rehearsal.enabled, false);
  assert.equal(first.probe.enabled, true);
  assert.deepEqual(active, parse(join(f.history('1'), 'receipt.json')));
  assert.deepEqual(f.calls.filter(a => a[0] === 'run').map(a => a[a.indexOf('/app/backup.mjs') + 1]), ['create', 'verify', 'restore', 'restore']);
  const [seed, rehearsal, live] = f.calls.filter(a => a[0] === 'create');
  for (const probe of [seed, rehearsal]) {
    assert.equal(probe[probe.indexOf('--network') + 1], 'none');
    assert.ok(probe.includes('CAMPAIGNS_ENABLED=0'));
  }
  assert.ok(live.includes('CAMPAIGNS_ENABLED=1') && live.includes('CAMPAIGNS_MAX_TOTAL_UPLOAD_BYTES=536870912'));
  assert.equal(live.includes('--publish'), false);
  assert.equal(f.containers.size, 1);
  assert.equal((await f.invoke('1', 'verify')).backup.sha256, hash);
  assert.equal((await f.invoke()).repeated, true);
  assert.equal(f.calls.filter(a => a[0] === 'create').length, 3);
  const data = join(f.history('1'), 'storage', 'live', 'campaigns.sqlite');
  writeFileSync(data, 'before upgrade');
  const second = await f.invoke('2');
  assert.equal(second.previousId, '1');
  assert.equal(f.containers.get(first.containerId).State.Running, false);
  assert.equal(f.containers.get(second.containerId).State.Running, true);
  assert.equal(readFileSync(data, 'utf8'), 'before upgrade');
  assert.ok(existsSync(join(f.history('1'), 'storage', 'snapshot')));
  assert.equal((await f.invoke('3')).previousId, '2');
  assert.equal(f.containers.size, 3);
  assert.deepEqual(readFileSync(f.main), original);
  assert.equal(existsSync(join(f.root, 'deploy.lock')), false);
});

test('the installed v3 service is checked against its receipt before the v4 upgrade', async t => {
  const f = fixture(t);
  await f.invoke();
  const prior = parse(f.active);
  prior.probe.schema = 3;
  f.legacyRun = prior.deploymentId;
  for (const file of [f.active,join(f.history('1'),'receipt.json')]) writeFileSync(file, JSON.stringify(prior));
  const result = await f.invoke('2');
  assert.equal(result.backup.schema, 3);
  assert.equal(result.rehearsal.schema, 4);
  assert.equal(result.probe.schema, 4);
});

test('strict CLI, main release, API, revision, free space and shared lock checks precede any container change', async t => {
  const f = fixture(t);
  for (const bad of [['up', commit, digest, '1'], ['deploy', commit, digest, '01'], ['deploy', commit, 'other:latest', '1'],
    ['deploy', commit, digest, '../escape'], ['deploy', 'HEAD', digest, '1'], ['verify', commit, digest, '1', 'etc']]) {
    await assert.rejects(rollout(bad, f.options), /Expected deploy/);
  }
  const main = readFileSync(f.main);
  writeFileSync(f.main, JSON.stringify({ status: 'active', manifest: { releaseCommit: '1'.repeat(40) } }));
  await assert.rejects(f.invoke(), /Main release/);
  writeFileSync(f.main, main);
  f.api.State.Health.Status = 'starting';
  await assert.rejects(f.invoke(), /Main backend/);
  f.api.State.Health.Status = 'healthy';
  f.image.Config.Labels[revision] = '2'.repeat(40);
  await assert.rejects(f.invoke(), /image identity/);
  f.image.Config.Labels[revision] = commit;
  f.options.freeSpace = () => 1;
  await assert.rejects(f.invoke(), /Insufficient space/);
  mkdirSync(join(f.root, 'deploy.lock'));
  await assert.rejects(f.invoke(), { code: 'EEXIST' });
  assert.ok(existsSync(join(f.root, 'deploy.lock')));
  assert.ok(!f.calls.some(a => ['run', 'create', 'start', 'stop', 'rm'].includes(a[0])));
});

test('registry digest, active receipt, image ID and actual container image must agree', async t => {
  const f = fixture(t);
  delete f.options.image;
  f.image.RepoDigests = ['ghcr.io/alexeyvilmost/dnd_cards/campaigns@sha256:' + '7'.repeat(64)];
  await assert.rejects(f.invoke(), /image identity/);
  f.image.RepoDigests.push(digest);
  const first = await f.invoke();
  await f.invoke('1', 'verify');
  await assert.rejects(rollout(['verify', commit, f.image.RepoDigests[0], '1'], f.options), /No active campaigns/);
  f.containers.get(first.containerId).Config.Image = f.image.RepoDigests[0];
  await assert.rejects(f.invoke('1', 'verify'), /Unowned/);
  assert.equal(f.containers.get(first.containerId).State.Running, true);
});

for (const [cause, scenario, expected] of [
  ['damaged snapshot', { rejectHash: 'verify' }, /Invalid backup/],
  ['anonymous access on rehearsal', { rejectProbe: 'rehearsal', rejectId: '2' }, /smoke failed/],
  ['failed to start', { rejectStart: '2' }, /start failed/],
  ['anonymous access on live', { rejectProbe: 'live', rejectId: '2' }, /smoke failed/],
]) test('previous deployment is restarted with original data after ' + cause, async t => {
  const f = fixture(t), first = await f.invoke(), original = readFileSync(f.active);
  Object.assign(f, scenario);
  await assert.rejects(f.invoke('2'), expected);
  assert.equal(parse(join(f.history('2'), 'failure.json')).rollback, 'restored');
  assert.deepEqual(readFileSync(f.active), original);
  assert.equal(f.containers.size, 1);
  assert.equal(f.containers.get(first.containerId).State.Running, true);
  assert.equal(existsSync(join(f.root, 'deploy.lock')), false);
  await assert.rejects(f.invoke('2'), { code: 'EEXIST' });
});

test('drift, conflicting DNS, stale receipts and backup changes fail closed without stopping anything', async t => {
  const f = fixture(t), first = await f.invoke();
  f.calls.length = 0;
  await assert.rejects(f.invoke('2', 'verify'), /No active campaigns/);
  const state = f.containers.get(first.containerId);
  f.containers.set('7'.repeat(64), structuredClone(state));
  await assert.rejects(f.invoke('2'), /alias already in use/);
  f.containers.delete('7'.repeat(64));
  const secondWriter = { ...structuredClone(state), Name: '/unknown', NetworkSettings: { Networks: {} } };
  secondWriter.Mounts[0].Destination = '/another-location';
  f.containers.set('7'.repeat(64), secondWriter);
  await assert.rejects(f.invoke('2'), /another writer/);
  f.containers.delete('7'.repeat(64));
  f.rejectHash = 'verify';
  await assert.rejects(f.invoke('1', 'verify'), /Invalid backup/);
  state.Mounts[0].Source = '/other';
  await assert.rejects(f.invoke('2'), /Unowned/);
  writeFileSync(f.active, JSON.stringify({ ...parse(f.active), previousId: '0' }));
  await assert.rejects(f.invoke('2'), /differs from history/);
  assert.ok(!f.calls.some(a => ['create', 'start', 'stop', 'rm'].includes(a[0])));
});
