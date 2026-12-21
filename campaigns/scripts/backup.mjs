#!/usr/bin/env node
// Standalone, so the exact script from the release can run beside the old image.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const database = 'campaigns.sqlite', wal = database + '-wal', manifest = 'manifest.json';
const format = 'campaigns-offline-v1';
const usage = `node backup.mjs create --source DATA --destination NEW_BACKUP --offline
node backup.mjs verify --source BACKUP --sha256 MANIFEST_SHA256
node backup.mjs restore --source BACKUP --sha256 MANIFEST_SHA256 --destination NEW_DATA`;

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const exists = async path => lstat(path).then(() => true, error => {
  if (error.code === 'ENOENT') return false;
  throw error;
});

async function newDirectory(source, destination) {
  const resolved = resolve(destination);
  const target = join(await realpath(dirname(resolved)), basename(resolved));
  const fromSource = relative(source, target);
  requireCondition(isAbsolute(fromSource) || fromSource.startsWith('..' + sep), 'Destination must be outside source');
  // mkdir without recursive mode reserves even an empty directory exclusively.
  await mkdir(target, { mode: 0o700 });
  await writeFile(join(target, '.incomplete'), '', { flag: 'wx', mode: 0o600 });
  return target;
}

async function regular(path) {
  const stat = await lstat(path, { bigint: true });
  requireCondition(stat.isFile() && stat.nlink === 1n, 'Expected a regular file without links');
  return stat;
}

// Paths come from the filesystem alone. Never resolve a path supplied by a manifest.
async function inventory(root, backup = false) {
  const tree = [];
  async function visit(name) {
    const path = join(root, name);
    const stat = await lstat(path, { bigint: true });
    if (stat.isDirectory()) {
      requireCondition(name !== database && name !== wal, 'Database path must be a file');
      tree.push({ path: name, directory: true });
      for (const child of (await readdir(path)).sort()) {
        requireCondition(!/[\\:\0]/.test(child), 'Unsupported media file name');
        await visit(name + '/' + child);
      }
    } else {
      requireCondition(name !== 'uploads' && stat.isFile() && stat.nlink === 1n, 'Invalid media tree or linked file');
      tree.push({ path: name, size: Number(stat.size), changed: stat.ctimeNs, modified: stat.mtimeNs });
    }
  }
  const names = await readdir(root);
  if (backup) requireCondition(names.length === 3 && names.includes(manifest), 'Unexpected or missing backup files');
  else requireCondition(!names.includes('.incomplete') && !names.includes(database + '-journal'), 'Incomplete data or rollback journal present');
  await visit(database);
  if (!backup && names.includes(wal)) await visit(wal);
  await visit('uploads');
  return tree;
}

async function digest(path, to) {
  const hash = createHash('sha256');
  if (to) {
    const input = createReadStream(path);
    input.on('data', chunk => hash.update(chunk));
    await pipeline(input, createWriteStream(to, { flags: 'wx', mode: 0o600 }));
  } else {
    for await (const chunk of createReadStream(path)) hash.update(chunk);
  }
  return hash.digest('hex');
}

async function transfer(source, entries, destination) {
  const files = [];
  for (const item of entries) {
    const to = destination && join(destination, item.path);
    if (item.directory) {
      if (to) await mkdir(to, { mode: 0o700 });
      files.push(item);
      continue;
    }
    const from = join(source, item.path);
    await regular(from);
    const hash = await digest(from, to);
    if (to) requireCondition(hash === await digest(to), 'Copied file SHA-256 mismatch');
    files.push({ path: item.path, size: item.size, sha256: hash });
  }
  return files;
}

async function header(path, length, offset = 0) {
  const file = await open(path, 'r');
  try {
    const bytes = Buffer.alloc(length);
    const result = await file.read(bytes, 0, length, offset);
    requireCondition(result.bytesRead === length, 'Truncated SQLite header');
    return bytes;
  } finally { await file.close(); }
}

async function consolidate(root) {
  const location = join(root, database);
  const log = join(root, wal);
  const hasWal = await exists(log) && (await regular(log)).size > 0;
  let generation;
  if (hasWal) {
    const bytes = await header(log, 32);
    const size = Number((await regular(log)).size);
    const page = bytes.readUInt32BE(8);
    requireCondition([0x377f0682, 0x377f0683].includes(bytes.readUInt32BE(0))
      && page >= 512 && page <= 65536 && (page & (page - 1)) === 0 && (size - 32) % (page + 24) === 0,
    'Invalid or incomplete WAL');
    generation = { salt: bytes.subarray(16, 24), frames: (size - 32) / (page + 24), frameBytes: page + 24 };
  }
  // Open the private copy only. SQLite rebuilds the shared-memory index and
  // checkpoints committed frames. DELETE makes the finished backup read-only portable.
  const db = new DatabaseSync(location, { timeout: 5000 });
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    const check = db.prepare('PRAGMA wal_checkpoint(FULL)').get();
    requireCondition(!check.busy && check.log === check.checkpointed, 'WAL checkpoint failed');
    if (generation?.frames && check.log < generation.frames) {
      // Reused WAL files may retain stale pages from an older salt generation.
      // Reject dropped frames belonging to this generation, even if the remaining DB is valid.
      requireCondition(check.log > 0, 'No recoverable WAL frames');
      const nextSalt = await header(log, 8, 32 + check.log * generation.frameBytes + 8);
      requireCondition(!generation.salt.equals(nextSalt), 'Unrecovered WAL frames');
    }
    requireCondition(db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode === 'delete', 'Could not consolidate database');
  } finally { db.close(); }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    requireCondition(!await exists(location + suffix), 'SQLite sidecar still present');
  }
}

async function inspectDatabase(root, files) {
  const location = join(root, database);
  const bytes = await header(location, 20);
  requireCondition(bytes[18] === 1 && bytes[19] === 1, 'Expected a standalone SQLite database');
  const index = new Map(files.map(entry => [entry.path, entry.size]));
  const db = new DatabaseSync(location, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    const checks = db.prepare('PRAGMA integrity_check').all();
    requireCondition(checks.length === 1 && checks[0].integrity_check === 'ok', 'SQLite integrity check failed');
    requireCondition(!db.prepare('PRAGMA foreign_key_check').get(), 'Foreign key check failed');
    const counts = {};
    for (const table of ['campaigns', 'files', 'versions', 'shares', 'rolls']) {
      counts[table] = db.prepare('SELECT count(*) AS n FROM ' + table).get().n;
    }
    const media = db.prepare("SELECT blob, kind, mime, size, width, height FROM files WHERE blob IS NOT NULL OR kind IN ('map','asset')");
    for (const row of media.iterate()) {
      requireCondition(typeof row.blob === 'string' && /^[a-zA-Z0-9_-]+$/.test(row.blob), 'Missing or invalid media reference');
      const base = 'uploads/' + row.blob + '/';
      requireCondition(row.size > 0 && index.get(base + 'original') === row.size, 'Missing media original or size mismatch');
      if (row.mime?.startsWith('image/') || row.kind === 'map') {
        requireCondition(index.get(base + 'preview.webp') > 0, 'Missing image preview');
      }
      if (row.kind === 'map') {
        requireCondition([row.width, row.height].every(n => Number.isInteger(n) && n > 0 && n <= 8192), 'Invalid map dimensions');
        const max = Math.ceil(Math.log2(Math.max(row.width, row.height)));
        for (let level = 0; level <= max; level++) {
          const scale = 2 ** (level - max) / 512;
          for (let x = 0; x < row.width * scale; x++) for (let y = 0; y < row.height * scale; y++) {
            requireCondition(index.get(base + `map_files/${level}/${x}_${y}.jpeg`) > 0, 'Missing map tile');
          }
        }
      }
    }
    const schema = db.prepare('PRAGMA user_version').get().user_version;
    requireCondition([1, 2, 3, 4].includes(schema), 'Unknown campaign schema');
    if (schema === 4) counts.share_fog = db.prepare('SELECT count(*) AS n FROM share_fog').get().n;
    return { schema, counts };
  } finally { db.close(); }
}

async function create(source, destination) {
  const before = await inventory(source);
  const target = await newDirectory(source, destination);
  const files = await transfer(source, before, target);
  requireCondition(isDeepStrictEqual(before, await inventory(source)), 'Source changed during backup');
  await consolidate(target);
  const location = join(target, database);
  const entries = [
    { path: database, size: Number((await regular(location)).size), sha256: await digest(location) },
    ...files.filter(item => item.path !== database && item.path !== wal),
  ];
  const stats = await inspectDatabase(target, entries);
  const body = JSON.stringify({ format, created: new Date().toISOString(), ...stats, entries }) + '\n';
  await writeFile(join(target, manifest), body, { flag: 'wx', mode: 0o600 });
  const hash = sha256(body);
  requireCondition(hash === await digest(join(target, manifest)), 'Manifest SHA-256 mismatch');
  await unlink(join(target, '.incomplete'));
  return { sha256: hash, ...stats, entries: entries.length };
}

async function verify(source, expected, destination) {
  const location = join(source, manifest);
  await regular(location);
  const body = await readFile(location);
  requireCondition(sha256(body) === expected, 'Manifest SHA-256 mismatch');
  const record = JSON.parse(body);
  requireCondition(record.format === format, 'Unsupported manifest format');
  const tree = await inventory(source, true);
  const target = destination && await newDirectory(source, destination);
  const entries = await transfer(source, tree, target);
  requireCondition(isDeepStrictEqual(entries, record.entries), 'Backup inventory or SHA-256 mismatch');
  const stats = await inspectDatabase(target || source, entries);
  requireCondition(stats.schema === record.schema && isDeepStrictEqual(stats.counts, record.counts), 'Database metadata mismatch');
  if (target) await unlink(join(target, '.incomplete'));
  return { sha256: expected, ...stats, entries: entries.length };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true, options: { source: { type: 'string' }, destination: { type: 'string' }, sha256: { type: 'string' },
      offline: { type: 'boolean' }, help: { type: 'boolean' } },
  });
  if (values.help) return console.log(usage);
  const command = positionals[0];
  requireCondition(positionals.length === 1 && ['create', 'verify', 'restore'].includes(command) && values.source
    && (command === 'verify' ? values.destination === undefined : values.destination)
    && (command === 'create' ? values.offline && !values.sha256 : !values.offline && /^[a-f0-9]{64}$/.test(values.sha256)), usage);
  const source = await realpath(values.source);
  const report = command === 'create' ? await create(source, values.destination) : await verify(source, values.sha256, values.destination);
  console.log(JSON.stringify({ ok: true, command, ...report }));
}

main().catch(error => {
  const reason = error.code || (error instanceof SyntaxError ? 'Invalid manifest JSON' : error.message);
  console.error(JSON.stringify({ ok: false, error: reason }));
  process.exitCode = 1;
});
