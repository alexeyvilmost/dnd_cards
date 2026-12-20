#!/usr/bin/env node
// Persistent Windows development stack. Disposable test clusters use testing/stack.mjs.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir, open, readFile, rename, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {parseArgs, parseEnv} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {cleanEnvironment, execute, repositoryRoot as root, resolveTool} from './testing/runtime.mjs';
import {localFetch} from './testing/guards.mjs';

const frontend = path.join(root, 'frontend');
const output = path.join(root, 'outputs/local-dev');
const registry = path.join(output, 'processes.json');
const binary = path.join(output, 'api.exe');
const artifact = path.join(output, 'worker/artifact.cjs');
const origin = 'http://localhost:3001';
const ports = {worker: 8090, api: 8080, frontend: 3001};
const local = port => 'http://127.0.0.1:' + port;
const campaignsIdentity = 'http://host.docker.internal:8080';
const fail = message => {throw Error(message);};

export function localConfig(settings, database, fallback = {}) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(database)) fail('Invalid local database name');
  let url, user, password;
  try {
    url = new URL(settings.DATABASE_URL);
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {fail('Invalid local DATABASE_URL');}
  // The backend builds a keyword DSN. Do not allow injected fields or overrides.
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || !Number(url.port) || url.hash || !['', '?sslmode=disable'].includes(url.search)
    || !user || !password || /[\s'\\\0]/.test(user + password)) fail('Expected loopback PostgreSQL with explicit port and local credentials');
  url.hostname = '127.0.0.1';
  url.pathname = '/' + database;
  url.search = '?sslmode=disable';
  const api = {DATABASE_URL: url.href, GIN_MODE: 'release', LISTEN_HOST: '127.0.0.1', PORT: '8080',
    RULES_WORKER_URL: local(8090), CORS_ALLOWED_ORIGINS: origin, OAUTH_FRONTEND_ORIGIN: origin};
  for (const key of ['JWT_SECRET', 'RULES_WORKER_TOKEN', 'ENCOUNTER_INVITE_SECRET']) {
    if (key === 'ENCOUNTER_INVITE_SECRET' && !settings[key]) continue;
    if (typeof settings[key] !== 'string' || settings[key].trim().length < 32) fail('Missing or short ' + key);
    api[key] = settings[key];
  }
  for (const provider of ['GOOGLE', 'YANDEX']) {
    for (const suffix of ['CLIENT_ID', 'CLIENT_SECRET']) {
      const key = 'OAUTH_' + provider + '_' + suffix;
      if (settings[key] || fallback[key]) api[key] = settings[key] || fallback[key];
    }
    api['OAUTH_' + provider + '_REDIRECT_URI'] = 'http://localhost:8080/api/auth/oauth/' + provider.toLowerCase() + '/callback';
  }
  return {api, pg: {PGHOST: url.hostname, PGPORT: url.port, PGUSER: user, PGPASSWORD: password,
    PGDATABASE: database, PGCONNECT_TIMEOUT: '4', PGSSLMODE: 'disable'}};
}

export async function checkPostgres(config, pgBin, configuredDirectory, start) {
  const tool = name => resolveTool(name, pgBin && path.join(pgBin, name + '.exe'));
  // Windows may virtualize LOCALAPPDATA for the launcher, while the native
  // postgres binary resolves its junction to a different physical path.
  const data = (await execute(tool('postgres'), ['-D', configuredDirectory, '-C', 'data_directory'])).trim();
  if (!path.isAbsolute(data)) fail('Cannot resolve PostgreSQL data directory');
  const run = (args, opts) => execute(tool('pg_ctl'), ['-D', data, ...args], opts);
  const port = config.pg.PGPORT;
  try {await run(['status']);} catch (error) {
    if (!start || error.code !== 3) fail('PostgreSQL unavailable. Check pg_ctl and ' + data);
    await checkPort(port);
    console.log('Starting PostgreSQL on loopback port ' + port);
    await run(['-l', path.join(output, 'postgres.log'), '-o', '-h 127.0.0.1 -p ' + port, '-w', '-t', '180', 'start'], {quiet: true});
  }
  const pid = (await readFile(path.join(data, 'postmaster.pid'), 'utf8')).split(/\r?\n/);
  if (pid[3] !== port || path.relative(data, pid[1]) !== '') fail('PostgreSQL cluster or port mismatch');
  const result = await execute(tool('psql'), ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    env: cleanEnvironment({...config.pg, PGCLIENTENCODING: 'UTF8'}), timeout: 8000,
    input: "SELECT current_database(),inet_server_addr(),inet_server_port(),current_setting('data_directory');"});
  const [database, host, actualPort, directory] = result.trim().split('|');
  if (database !== config.pg.PGDATABASE || host !== config.pg.PGHOST || actualPort !== port
    || path.relative(data, directory) !== '') fail('Connected to the wrong database or cluster');
}

async function checkCampaigns(start) {
  const env = cleanEnvironment({CAMPAIGNS_BAG_API_URL: campaignsIdentity});
  const docker = args => execute('docker', args, {env});
  const endpoint = (await docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])).trim();
  if (!endpoint.startsWith('npipe:////./pipe/')) fail('Local Docker Desktop context required');
  const file = path.join(root, 'docker-compose.campaigns.yml');
  const compose = ['compose', '--env-file', 'NUL', '-f', file];
  const id = (await docker([...compose, 'ps', '-a', '-q', 'campaigns'])).trim();
  if (id) {
    if (!/^[a-f0-9]{64}$/.test(id)) fail('Expected one campaigns container');
    const [container] = JSON.parse(await docker(['inspect', id]));
    if (path.relative(file, container.Config.Labels['com.docker.compose.project.config_files']) !== '') {
      fail('Campaigns belongs to a different checkout');
    }
    if (container.State.Running) {
      if (!container.Config.Env.includes('BAG_API_URL=' + campaignsIdentity)) fail('Running campaigns targets a different API. Stop that stack first.');
      return;
    }
  }
  if (!start) fail('Campaigns is not running');
  await checkPort(8091);
  console.log('Building and starting campaigns');
  await execute('docker', [...compose, 'up', '--build', '-d', 'campaigns'], {env, log: path.join(output, 'campaigns.log')});
}

async function checkPort(port) {
  const server = createServer().listen(Number(port), '127.0.0.1');
  try {await once(server, 'listening');}
  catch {fail('Port ' + port + ' unavailable. Stop its owner first.');}
  finally {server.close();}
}

// Check the creation time and executable on the same Process object that is
// stopped. A stale PID alone must never authorise terminating another process.
async function ownedProcess(name, pid, ticks = '', stop = false) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Object.hasOwn(ports, name)) return '';
  const env = cleanEnvironment({DEV_PID: String(pid), DEV_TICKS: ticks, DEV_EXE: name === 'api' ? binary : process.execPath});
  const command = `
    $ErrorActionPreference = 'Stop'
    $p = Get-Process -Id $env:DEV_PID -ErrorAction SilentlyContinue
    if (!$p -or $p.Path -ne $env:DEV_EXE) {exit 0}
    $started = $p.StartTime.ToUniversalTime().Ticks.ToString()
    if ($env:DEV_TICKS -and $env:DEV_TICKS -ne $started) {exit 0}
    ${stop ? 'if ($env:DEV_TICKS) { $p.Kill(); if (!$p.WaitForExit(10000)) {exit 1} }' : ''}
    $started`;
  return (await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {env, timeout: 15000})).trim();
}

async function save(state) {
  await writeFile(registry + '.tmp', JSON.stringify(state, null, 2));
  await rename(registry + '.tmp', registry);
}

async function startService(state, name, args, env, cwd = output) {
  const log = await open(path.join(output, name + '.log'), 'a');
  let child;
  try {
    child = spawn(name === 'api' ? binary : process.execPath, args,
      {cwd, env: cleanEnvironment(env), stdio: ['ignore', log.fd, log.fd], windowsHide: true, detached: true});
    await once(child, 'spawn');
    child.unref();
    const ticks = await ownedProcess(name, child.pid);
    if (!ticks || child.exitCode !== null) fail(name + ' exited. See outputs/local-dev/' + name + '.log');
    state.processes[name] = {pid: child.pid, ticks};
    await save(state);
  } catch (error) {if (child?.pid && child.exitCode === null) child.kill(); throw error;}
  finally {await log.close();}
  return child;
}

async function manage(state, stop) {
  for (const name of Object.keys(ports).reverse()) {
    const record = state.processes[name];
    if (!record) continue;
    const matched = /^\d+$/.test(record.ticks) && await ownedProcess(name, record.pid, record.ticks, stop);
    if (!matched || stop) delete state.processes[name];
    if (matched && stop) console.log('Stopped ' + name);
  }
  if (stop) await save(state);
}

async function checkService(name, start, probe, child) {
  const deadline = Date.now() + (start ? 150000 : 0);
  do {
    if (child && child.exitCode !== null) fail(name + ' exited. See outputs/local-dev/');
    try {if (await probe()) {console.log(name + ' OK'); return;}} catch {}
    if (Date.now() >= deadline) break;
    await delay(500);
  } while (true);
  fail(name + ' is not ready. See outputs/local-dev/');
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals: true, options: Object.fromEntries(
    ['database', 'env-file', 'go', 'pg-bin'].map(key => [key, {type: 'string'}]))});
  const [action = 'start'] = positionals;
  if (!['start', 'stop', 'status'].includes(action) || positionals.length > 1) fail('Expected start, status or stop');
  await mkdir(output, {recursive: true});
  const state = existsSync(registry) ? JSON.parse(await readFile(registry, 'utf8')) : {processes: {}};
  await manage(state, action === 'stop');
  if (action === 'stop') return;
  const active = Object.keys(state.processes).length;
  const home = path.join(process.env.LOCALAPPDATA, 'dnd-cards-dev');
  const file = path.resolve(values['env-file'] ?? (active && state.file || path.join(home, 'local-env.json')));
  const database = values.database ?? (active && state.database || 'handouts_local_20261023');
  if (active && (database !== state.database || file !== state.file)) fail('Stop the previous stack before switching databases or configuration');
  let settings;
  try {settings = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));}
  catch {fail('Cannot read private local-env.json. Check path and JSON format.');}
  const dotenv = path.join(root, '.env');
  const config = localConfig(settings, database, existsSync(dotenv) ? parseEnv(await readFile(dotenv, 'utf8')) : {});
  const start = action === 'start';
  const fresh = start && !active;
  if (!start && !active) fail('No managed services are running. Run node scripts/start-local.mjs');
  if (active && (active !== 3 || state.port !== config.pg.PGPORT)) fail('Partial stack or changed port. Run stop, then start.');
  if (fresh) {
    for (const port of Object.values(ports)) await checkPort(port);
    if (!existsSync(path.join(frontend, 'node_modules/vite/bin/vite.js'))) fail('Run npm --prefix frontend ci first');
    Object.assign(state, {file, database, port: config.pg.PGPORT});
  }
  console.log('Local database ' + database + ' on port ' + config.pg.PGPORT);
  await checkPostgres(config, values['pg-bin'] || process.env.TEST_PG_BIN, path.join(home, 'postgres/data'), start);
  await checkCampaigns(start);
  const health = async (base, route) => (await localFetch(base, route, {signal: AbortSignal.timeout(2500)})).json();
  try {
    let workerProcess;
    if (fresh) {
      console.log('Building API and rules worker');
      await execute(resolveTool('go', values.go || process.env.TEST_GO), ['build', '-o', binary, '.'],
        {cwd: path.join(root, 'backend'), log: path.join(output, 'build-api.log')});
      await execute(process.execPath, ['worker/build.mjs', '--out-dir', path.dirname(artifact)],
        {cwd: frontend, log: path.join(output, 'build-worker.log')});
      workerProcess = await startService(state, 'worker', ['worker/server.mjs'], {LISTEN_HOST: '127.0.0.1', PORT: '8090',
        RULES_WORKER_TOKEN: config.api.RULES_WORKER_TOKEN, RULES_ARTIFACTS_DIR: path.join(root, 'outputs/handouts-rules-artifacts')});
    }
    const expected = 'sha256:' + createHash('sha256').update(await readFile(artifact)).digest('hex');
    await checkService('Worker', fresh, async () => {
      const worker = await health(local(8090), '/health');
      return worker.status === 'ok' && worker.component === 'rulesWorker' && worker.artifactHash === expected;
    }, workerProcess);
    const apiProcess = fresh && await startService(state, 'api', [], config.api);
    await checkService('API', fresh, async () => {
      const api = await health(local(8080), '/api/health');
      return api.status === 'ok' && api.component === 'backend';
    }, apiProcess);
    const uiProcess = fresh && await startService(state, 'frontend', ['node_modules/vite/bin/vite.js', '--config', 'vite.config.ts',
      '--host', '127.0.0.1', '--port', '3001', '--strictPort'], {CI: 'true', VITE_API_URL: '/', DEV_CANONICAL_ORIGIN: origin,
      DEV_API_PROXY_TARGET: local(8080), DEV_CAMPAIGNS_PROXY_TARGET: local(8091)}, frontend);
    await checkService('UI and API proxy', fresh, async () => (await localFetch(origin, '/login')).ok
      && (await health(origin, '/api/health')).component === 'backend', uiProcess);
    // Missing headers would be rejected inside campaigns without checking API connectivity.
    await checkService('Campaigns and identity API', start, async () =>
      (await health(origin, '/campaigns-api/health')).service === 'campaigns'
      && (await fetch(origin + '/campaigns-api/campaigns', {headers: {Authorization:'Bearer invalid'},
        redirect: 'error', signal: AbortSignal.timeout(6000)})).status === 401);
    if (fresh) await execute(process.execPath, ['scripts/testing/check-local-auth-origin.mjs'], {log: path.join(output, 'auth-routing.log')});
    console.log('Bag of Holding ready at ' + origin);
  } catch (error) {
    if (fresh) await manage(state, true);
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lock = createServer().listen('\\\\.\\pipe\\bagofholding-local-development');
  try {await once(lock, 'listening'); await main();}
  catch (error) {console.error(error.code === 'EADDRINUSE' ? 'Another local operation is running' : error.message); process.exitCode = 1;}
  finally {lock.close();}
}
