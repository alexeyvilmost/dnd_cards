#!/usr/bin/env node
// Standalone host adapter. It shares the main deploy lock, but never edits the
// main deployment, proxy or network. Only exact, receipt-bound container IDs
// can be stopped. Every generation has a separate persistent data directory.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chownSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, rmdirSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = '/opt/bagofholding', PREFIX = 'boh-campaigns';
const IMAGE = /^ghcr\.io\/alexeyvilmost\/dnd_cards\/campaigns@sha256:[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/, ID = /^[1-9]\d{0,19}$/, HEX = /^[a-f0-9]{64}$/;
const revision = 'org.opencontainers.image.revision', label = 'ru.bagofholding.campaigns';
const quota = 536870912;
const execute = promisify(execFile);
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const now = () => new Date().toISOString();
const privateFile = path => {
  const file = lstatSync(path);
  assert(file.isFile() && file.nlink === 1, 'Expected a regular deployment document');
  return JSON.parse(readFileSync(path, 'utf8'));
};
const safeDir = path => {
  assert(lstatSync(path).isDirectory() && realpathSync(path) === path, 'Expected a real directory');
  return path;
};
function write(path, data, replace = false) {
  const file = replace ? path + '.' + randomUUID() : path;
  const fd = openSync(file, 'wx', 0o600);
  try { writeFileSync(fd, JSON.stringify(data) + '\n'); fsyncSync(fd); }
  finally { closeSync(fd); }
  if (replace) renameSync(file, path);
}
function treeBytes(path) {
  const stat = lstatSync(path);
  if (stat.isFile() && stat.nlink === 1) return Math.max(stat.size, 4096);
  assert(stat.isDirectory(), 'Invalid file in campaigns data');
  return readdirSync(path).reduce((total, entry) => total + treeBytes(join(path, entry)), 4096);
}
function freeSpace(path) {
  const info = statfsSync(path);
  return info.bavail * info.bsize;
}
async function dockerCommand(args) {
  try {
    const { stdout } = await execute('docker', args, { timeout: 600_000, maxBuffer: 8 * 1024 * 1024 });
    return stdout.trim();
  } catch {
    // Container inspection can contain credentials. Never forward raw output.
    throw new Error('Docker operation failed: ' + args[0]);
  }
}
const smoke = `
  const base='http://127.0.0.1:8090/campaigns-api';
  const get=path=>fetch(base+path,{signal:AbortSignal.timeout(3000),redirect:'error'});
  const health=await get('/health');
  const h=await health.json();
  const anon=await get('/campaigns');
  console.log(JSON.stringify({http:health.status,service:h.service,status:h.status,schema:h.schema,
    database:h.database,enabled:h.enabled===true,anonymous:anon.status}));
`;

export async function rollout(argv, options = {}) {
  const [command, sourceCommit, imageDigest, deploymentId] = argv;
  assert(argv.length === 4 && argv.every(arg => typeof arg === 'string') && ['deploy', 'verify'].includes(command)
    && COMMIT.test(sourceCommit) && IMAGE.test(imageDigest) && ID.test(deploymentId), 'Expected deploy|verify sourceCommit imageDigest deploymentId');
  const root = safeDir(resolve(options.root ?? ROOT));
  const bindRoot = options.bindRoot ?? root;
  const prefix = options.prefix ?? PREFIX, network = options.network ?? 'bagofholding_edge', backend = options.backend ?? 'bagofholding-backend-1';
  const image = options.image ?? imageDigest;
  if (Object.keys(options).length) {
    assert(root !== ROOT && prefix !== PREFIX && network !== 'bagofholding_edge' && backend !== 'bagofholding-backend-1'
      && bindRoot !== ROOT && [prefix, network, backend].every(s => /^[a-z0-9][a-z0-9_-]+$/.test(s)), 'Overrides require an isolated test environment');
  }
  assert(posix.isAbsolute(bindRoot) && !/[,\r\n]/.test(bindRoot) && posix.normalize(bindRoot) === bindRoot, 'Invalid Docker bind root');
  const docker = options.docker ?? dockerCommand;
  const lock = join(root, 'deploy.lock'), home = join(root, 'campaign-service'), active = join(home, 'active.json');
  const history = join(home, 'history'), run = join(history, deploymentId), store = join(run, 'storage');
  const directory = id => posix.join(bindRoot, 'campaign-service', 'history', id, 'storage');
  const liveData = id => directory(id) + '/live';
  const mount = (from, to, readOnly = false) => ['--mount', `type=bind,src=${from},dst=${to}${readOnly ? ',readonly' : ''}`];
  const inspect = async (type, name) => {
    const rows = JSON.parse(await docker([type, 'inspect', name]));
    assert(rows.length === 1, 'Unexpected Docker inventory');
    return rows[0];
  };
  const liveName = id => prefix + '-' + id;
  const probeName = prefix + '-probe-' + deploymentId;
  const common = ['--pull=never', '--user', 'node', '--read-only', '--tmpfs', '/tmp:mode=1777,size=256m',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '192', '--memory', '768m',
    '--log-opt', 'max-size=10m', '--log-opt', 'max-file=3'];
  const variables = ['BAG_API_URL=http://backend:8080', 'COOKIE_SECURE=true', 'CAMPAIGNS_DATA_DIR=/data',
    'HOST=0.0.0.0', 'PORT=8090', 'CAMPAIGNS_MAX_TOTAL_UPLOAD_BYTES=' + quota];

  async function mainReady(allowed) {
    const main = privateFile(join(root, 'active.json'));
    // A later main release may continue using the separately pinned service.
    // Verification still requires the exact original service receipt and image.
    assert(main.status === 'active' && COMMIT.test(main.manifest?.releaseCommit)
      && (command === 'verify' || main.manifest.releaseCommit === sourceCommit), 'Main release mismatch');
    const api = await inspect('container', backend);
    const edge = await inspect('network', network);
    assert(api.Name === '/' + backend && api.State.Running && api.State.Health?.Status === 'healthy'
      && edge.Name === network && edge.Containers?.[api.Id] && api.NetworkSettings.Networks[network]?.Aliases?.includes('backend'), 'Main backend unavailable');
    assert(!allowed || edge.Containers[allowed], 'Campaigns service disconnected from edge');
    // Docker DNS is round-robin for duplicate network aliases.
    for (const id of Object.keys(edge.Containers)) {
      if (id === allowed || id === api.Id) continue;
      const peer = await inspect('container', id);
      const aliases = peer.NetworkSettings.Networks[network]?.Aliases ?? [];
      assert(!aliases.includes(prefix) && !aliases.includes('backend') && peer.Name !== '/' + prefix, 'Network alias already in use');
    }
  }

  async function checkExclusiveWriter(identity) {
    // A different container could mount this same host path under an unrelated
    // name or destination. Inspect mount metadata only, never its environment.
    const source = liveData(identity.deploymentId);
    const running = (await docker(['ps', '-q', '--no-trunc'])).split('\n').filter(id => id && id !== identity.containerId);
    assert(running.every(id => HEX.test(id)), 'Invalid running container inventory');
    for (let i = 0; i < running.length; i += 50) {
      const output = await docker(['container', 'inspect', '--format', '{{json .Mounts}}', ...running.slice(i, i + 50)]);
      for (const line of output.split('\n')) {
        for (const item of JSON.parse(line) ?? []) {
          if (!item.RW || item.Type !== 'bind') continue;
          const other = posix.join(item.Source, '/');
          assert(!(source + '/').startsWith(other) && !other.startsWith(source + '/'), 'Campaigns data has another writer');
        }
      }
    }
  }

  function validateReceipt(receipt) {
    assert(receipt?.status === 'active' && typeof receipt.deploymentId === 'string' && ID.test(receipt.deploymentId) && COMMIT.test(receipt.sourceCommit)
      && IMAGE.test(receipt.imageDigest) && HEX.test(receipt.containerId) && /^sha256:[a-f0-9]{64}$/.test(receipt.imageId)
      && HEX.test(receipt.backup?.sha256) && receipt.restoreDrill === 'passed', 'Invalid previous campaigns receipt');
    const dir = safeDir(join(history, receipt.deploymentId));
    safeDir(join(dir, 'storage')); safeDir(join(dir, 'storage', 'live')); safeDir(join(dir, 'storage', 'snapshot'));
    assert(isDeepStrictEqual(privateFile(join(dir, 'receipt.json')), receipt), 'Campaigns receipt differs from history');
  }

  async function owned(identity, mode = 'live', data = liveData(identity.deploymentId)) {
    const { containerId, deploymentId: id } = identity;
    assert(HEX.test(containerId), 'Invalid campaigns container ID');
    const state = await inspect('container', containerId);
    const config = state.Config, live = mode === 'live';
    const bind = state.Mounts?.find(row => row.Destination === '/data');
    assert(state.Id === containerId && state.Name === '/' + (live ? liveName(id) : probeName)
      && config.Labels?.[label] === prefix && config.Labels[label + '.run'] === id && config.Labels[label + '.role'] === mode
      && state.Image === identity.imageId && config.Labels[revision] === identity.sourceCommit && config.User === 'node'
      && config.Image === (options.image ?? identity.imageDigest) && state.Mounts.length === 1
      && bind?.Type === 'bind' && bind.Source === data && bind.RW && !state.HostConfig.Privileged
      && !Object.keys(state.HostConfig.PortBindings ?? {}).length && !state.HostConfig.PublishAllPorts
      && state.HostConfig.NetworkMode === (live ? network : 'none'), 'Unowned or altered campaigns container');
    if (live) {
      assert(state.HostConfig.RestartPolicy.Name === 'unless-stopped' && config.Hostname === prefix
        && [...variables, 'CAMPAIGNS_ENABLED=1'].every(value => config.Env.includes(value)), 'Campaigns runtime mismatch');
    }
    return state;
  }

  async function health(id, enabled, expectedSchema) {
    const result = JSON.parse(await docker(['exec', id, 'node', '--input-type=module', '-e', smoke]));
    assert(result.http === 200 && result.service === 'campaigns' && result.status === 'ok' && [3, 4].includes(expectedSchema) && result.schema === expectedSchema
      && result.database === 'ok' && result.enabled === enabled && result.anonymous === 401, 'Campaigns smoke failed');
    return result;
  }

  async function ready(identity, mode, data) {
    for (let attempt = 0; attempt < (options.attempts ?? 45); attempt++) {
      const state = await owned(identity, mode, data);
      assert(state.State.Running && !state.State.Restarting, 'Campaigns process exited');
      // The endpoint may be absent on containers whose start failed. Removing
      // such a candidate by its verified ID must remain possible for rollback.
      if (mode === 'live') assert(state.NetworkSettings.Networks[network]?.Aliases?.includes(prefix), 'Campaigns runtime mismatch');
      if (state.State.Health?.Status === 'healthy') return health(identity.containerId, mode === 'live', identity.probe?.schema ?? 4);
      await sleep(1000);
    }
    throw new Error('Campaigns health timeout');
  }

  async function make(mode, data, imageId) {
    const live = mode === 'live';
    const networkArgs = live ? ['--network', network, '--network-alias', prefix, '--hostname', prefix, '--restart', 'unless-stopped']
      : ['--network', 'none'];
    const env = [...variables, 'CAMPAIGNS_ENABLED=' + (live ? '1' : '0')];
    const containerId = await docker(['create', ...common, '--init', '--name', live ? liveName(deploymentId) : probeName,
      '--label', label + '=' + prefix, '--label', label + '.run=' + deploymentId, '--label', label + '.role=' + mode,
      ...networkArgs, ...mount(data, '/data'), ...env.flatMap(value => ['--env', value]),
      '--health-interval=2s', '--health-timeout=4s', '--health-retries=10', '--entrypoint', 'node', image, '/app/dist/server.mjs']);
    assert(HEX.test(containerId), 'Invalid created container ID');
    return { containerId, imageId, imageDigest, sourceCommit, deploymentId };
  }

  async function stop(identity, mode, data) {
    const state = await owned(identity, mode, data);
    if (state.State.Running) await docker(['stop', '--time', '60', identity.containerId]);
    assert(!(await owned(identity, mode, data)).State.Running, 'Campaigns container did not stop');
  }
  async function isolated(mode, data, imageId) {
    const probe = await make(mode, data, imageId);
    try {
      await docker(['start', probe.containerId]);
      return await ready(probe, mode, data);
    } finally {
      await stop(probe, mode, data);
      await docker(['rm', probe.containerId]);
    }
  }
  async function backupTask(action, source, sha, destination) {
    const args = ['run', '--rm', ...common, '--network', 'none', ...mount(source, '/data', true)];
    if (destination) args.push(...mount(directory(deploymentId), '/work'));
    args.push('--entrypoint', 'node', image, '/app/backup.mjs', action, '--source', '/data');
    if (destination) args.push('--destination', '/work/' + destination);
    if (action === 'create') args.push('--offline'); else args.push('--sha256', sha);
    const report = JSON.parse(await docker(args));
    assert(report.ok === true && report.command === action && HEX.test(report.sha256) && (!sha || report.sha256 === sha)
      && [1, 2, 3, 4].includes(report.schema) && Number.isSafeInteger(report.entries) && report.entries >= 2
      && ['campaigns', 'files', 'versions', 'shares', 'rolls', ...(report.schema === 4 ? ['share_fog'] : [])].every(key => Number.isSafeInteger(report.counts?.[key]) && report.counts[key] >= 0),
    'Invalid backup report');
    const { sha256, schema, entries, counts } = report;
    return { sha256, schema, entries, counts };
  }

  mkdirSync(lock, { mode: 0o700 });
  try {
    write(join(lock, 'owner.json'), { pid: process.pid, startedAt: now(), service: 'campaigns', deploymentId });
    if (!existsSync(home) && command === 'deploy') mkdirSync(home, { mode: 0o700 });
    safeDir(home);
    assert(options.testMount || process.platform === 'win32' || (lstatSync(home).mode & 0o777) === 0o700, 'Campaigns directory must be private');
    if (!existsSync(history) && command === 'deploy') mkdirSync(history, { mode: 0o700 });
    safeDir(history);
    const names = readdirSync(home);
    const installed = names.includes('active.json');
    const prior = installed ? privateFile(active) : null;
    if (installed) validateReceipt(prior);
    else assert(names.every(entry => entry === 'history') && readdirSync(history).every(id =>
      ID.test(id) && existsSync(join(history, id, 'failure.json')) && !existsSync(join(history, id, 'receipt.json'))),
    'Missing active campaigns state');
    await mainReady(prior?.containerId);
    const candidate = await inspect('image', image);
    assert(/^sha256:[a-f0-9]{64}$/.test(candidate.Id) && candidate.Config.User === 'node'
      && candidate.Config.Labels?.[revision] === sourceCommit && candidate.Config.Healthcheck?.Test?.length
      && (options.image || candidate.RepoDigests?.includes(imageDigest)), 'Campaigns image identity mismatch');
    const siblings = await docker(['ps', '-a', '--no-trunc', '--filter', 'name=^/' + prefix + '($|-)', '--format', '{{.ID}}']);
    for (const id of siblings.split('\n').filter(Boolean)) {
      if (id === prior?.containerId) continue;
      const state = await inspect('container', id);
      const oldRun = state.Config.Labels?.[label + '.run'];
      assert(ID.test(oldRun) && !state.State.Running, 'Unexpected campaigns container');
      const archived = privateFile(join(history, oldRun, 'receipt.json'));
      assert(archived.containerId === id && archived.deploymentId === oldRun, 'Unrecorded campaigns container');
      await owned(archived);
    }
    if (prior) await checkExclusiveWriter(prior);
    const repeat = prior?.deploymentId === deploymentId;
    if (command === 'verify' || repeat) {
      assert(repeat && prior.sourceCommit === sourceCommit && prior.imageDigest === imageDigest && prior.imageId === candidate.Id,
        'No active campaigns receipt for this release');
      const probe = await ready(prior, 'live');
      const check = await backupTask('verify', directory(deploymentId) + '/snapshot', prior.backup.sha256);
      assert(isDeepStrictEqual(check, prior.backup), 'Backup metadata changed');
      return { ...prior, command, repeated: repeat && command === 'deploy', probe };
    }
    if (prior) await ready(prior, 'live');
    const previousBytes = prior ? treeBytes(join(history, prior.deploymentId, 'storage', 'live')) : 0;
    const free = (options.freeSpace ?? freeSpace)(home);
    assert(free >= previousBytes * 3 + quota + 1024 ** 3, 'Insufficient space for snapshot, rehearsal, live copy and reserve');
    mkdirSync(run, { mode: 0o700 });
    const intent = { deploymentId, sourceCommit, imageDigest, imageId: candidate.Id, previousId: prior?.deploymentId ?? null, startedAt: now() };
    let stopped = false, live;
    try {
      mkdirSync(store, { mode: 0o700 });
      if (!options.testMount) chownSync(store, 1000, 1000);
      write(join(run, 'intent.json'), intent);
      let source;
      if (prior) {
        source = liveData(prior.deploymentId);
        stopped = true;
        await stop(prior, 'live');
      } else {
        const seed = join(store, 'seed');
        mkdirSync(seed, { mode: 0o700 });
        if (!options.testMount) chownSync(seed, 1000, 1000);
        source = directory(deploymentId) + '/seed';
        await isolated('seed', source, candidate.Id);
      }
      const backup = await backupTask('create', source, null, 'snapshot');
      const snapshot = directory(deploymentId) + '/snapshot';
      write(join(run, 'backup.json'), backup);
      const check = async (operation, target) => {
        const proof = await backupTask(operation, snapshot, backup.sha256, target);
        assert(isDeepStrictEqual(proof, backup), 'Backup rehearsal report mismatch');
      };
      await check('verify');
      await check('restore', 'rehearsal');
      const rehearsal = await isolated('rehearsal', directory(deploymentId) + '/rehearsal', candidate.Id);
      write(join(run, 'rehearsal.json'), { sha256: backup.sha256, rehearsal, completedAt: now() });
      await check('restore', 'live');
      await mainReady();
      live = await make('live', liveData(deploymentId), candidate.Id);
      await docker(['start', live.containerId]);
      const probe = await ready(live, 'live');
      await mainReady(live.containerId);
      const receipt = { ...intent, status: 'active', containerId: live.containerId, backup, restoreDrill: 'passed', rehearsal, probe, completedAt: now() };
      write(join(run, 'receipt.json'), receipt);
      write(active, receipt, true);
      return { ...receipt, command, repeated: false };
    } catch (failure) {
      let rollback = stopped ? 'restored' : 'not-needed';
      try {
        if (live) {
          await stop(live, 'live');
          await docker(['rm', live.containerId]);
        }
        if (stopped) {
          if (!(await owned(prior)).State.Running) await docker(['start', prior.containerId]);
          await ready(prior, 'live');
        }
      } catch { rollback = 'manual-recovery-required'; }
      write(join(run, 'failure.json'), { ...intent, rollback, failedAt: now() });
      if (rollback === 'manual-recovery-required') throw new Error('Campaigns rollback failed, manual recovery required');
      throw failure;
    }
  } finally {
    unlinkSync(join(lock, 'owner.json'));
    rmdirSync(lock);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await rollout(process.argv.slice(2)))); }
  catch (error) {
    console.error(JSON.stringify({ status: 'failed', error: error.code ?? (error instanceof SyntaxError ? 'Malformed host record' : error.message) }));
    process.exitCode = 1;
  }
}
