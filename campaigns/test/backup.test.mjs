import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../src/store.mjs';

const script = fileURLToPath(new URL('../scripts/backup.mjs', import.meta.url));
const hash = data => createHash('sha256').update(data).digest('hex');
function run(args, failure) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' } });
  if (failure) {
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.match(result.stderr, failure);
    assert.equal(result.stdout, '');
    return;
  }
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, true);
  return report;
}

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'campaigns-test-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const source = join(root, 'source'), backup = join(root, 'backup'), restored = join(root, 'restored');
  const db = openStore(source);
  const dir = join(source, 'uploads', 'map-1');
  await mkdir(join(dir, 'map_files', '0'), { recursive: true });
  await writeFile(join(dir, 'original'), 'image');
  await writeFile(join(dir, 'preview.webp'), 'preview');
  await writeFile(join(dir, 'map_files', '0', '0_0.jpeg'), 'tile');
  await mkdir(join(source, 'incoming'));
  await writeFile(join(source, 'incoming', 'ignored'), 'unfinished upload');
  try {
    db.exec(`
      PRAGMA wal_autocheckpoint=0;
      PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO campaigns (id,owner,name,created_at,updated_at) VALUES ('world','gm','PRIVATE_TITLE','today','today');
      INSERT INTO files (id,campaign_id,kind,name,hidden,blob,mime,size,width,height,created_at,updated_at)
        VALUES ('map','world','map','private',1,'map-1','image/png',5,1,1,'today','today');
      INSERT INTO versions VALUES ('map',1,'{"secret":true}','today');
      INSERT INTO shares VALUES ('PRIVATE_HASH','world','map','today');
      INSERT INTO rolls VALUES ('command','actor','map','1d20','{"total":7}','today');
    `);
    if (options.old) db.exec('DROP TABLE share_fog; ALTER TABLE files DROP COLUMN page_type; PRAGMA user_version=2');
    else db.exec("INSERT INTO share_fog(token_hash,map_id,cells) VALUES ('PRIVATE_HASH','map','[7]')");
    if (options.invalid) db.exec("PRAGMA foreign_keys=OFF; UPDATE files SET campaign_id='missing'");
    if (options.wal) {
      // Capture the exact stopped/crashed state with committed frames still in WAL.
      for (const name of ['campaigns.sqlite', 'campaigns.sqlite-wal']) await copyFile(join(source, name), join(root, name));
    }
  } finally { db.close(); }
  if (options.wal) {
    for (const name of ['campaigns.sqlite', 'campaigns.sqlite-wal']) await copyFile(join(root, name), join(source, name));
  }
  const create = ['create', '--source', source, '--destination', backup, '--offline'];
  const verify = sha => ['verify', '--source', backup, '--sha256', sha];
  const restore = sha => ['restore', '--source', backup, '--destination', restored, '--sha256', sha];
  return { root, source, backup, restored, dir, create, verify, restore };
}

test('offline copy checkpoints WAL on the destination only and rehearses a complete restore', async t => {
  const { source, backup, restored, create, verify, restore } = await fixture(t, { wal: true });
  const snapshot = async () => Promise.all((await readdir(source)).map(async name => {
    const path = join(source, name);
    return [name, (await stat(path)).isFile() ? hash(await readFile(path)) : null];
  }));
  const before = await snapshot();
  const report = run(create);
  assert.deepEqual(await snapshot(), before);
  assert.equal(report.schema, 4);
  assert.deepEqual(report.counts, { campaigns: 1, files: 1, versions: 1, shares: 1, rolls: 1, share_fog: 1 });
  const manifest = await readFile(join(backup, 'manifest.json'));
  assert.equal(report.sha256, hash(manifest));
  assert.doesNotMatch(manifest.toString(), /PRIVATE_|secret|actor/);
  assert.deepEqual((await readdir(backup)).sort(), ['campaigns.sqlite', 'manifest.json', 'uploads']);
  assert.equal(run(verify(report.sha256)).sha256, report.sha256);
  assert.deepEqual(run(restore(report.sha256)).counts, report.counts);
  assert.deepEqual((await readdir(restored)).sort(), ['campaigns.sqlite', 'uploads']);
  assert.equal(await readFile(join(restored, 'uploads', 'map-1', 'map_files', '0', '0_0.jpeg'), 'utf8'), 'tile');
  const db = openStore(restored);
  try {
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(db.prepare('SELECT snapshot FROM versions').get().snapshot, '{"secret":true}');
    assert.equal(db.prepare('SELECT result FROM rolls').get().result, '{"total":7}');
    assert.equal(db.prepare('SELECT token_hash FROM shares').get().token_hash, 'PRIVATE_HASH');
    assert.equal(db.prepare('SELECT cells FROM share_fog').get().cells, '[7]');
    assert.equal(db.prepare('SELECT hidden FROM files').get().hidden, 1);
    db.exec("UPDATE campaigns SET name='rehearsal'");
  } finally { db.close(); }
  assert.deepEqual(await snapshot(), before);
  assert.equal(run(verify(report.sha256)).sha256, report.sha256);
});

test('old deployments can be backed up and opened by the new service on the rehearsal copy', async t => {
  const { create, restore, restored } = await fixture(t, { old: true });
  const report = run(create);
  assert.equal(report.schema, 2);
  assert.equal(run(restore(report.sha256)).schema, 2);
  const db = openStore(restored);
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
    assert.equal(db.prepare('SELECT page_type FROM files').get().page_type, null);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally { db.close(); }
});

test('requires offline acknowledgement, separate paths and fresh targets even when empty', async t => {
  const { source, create, restored, restore } = await fixture(t);
  run(create.slice(0, -1), /offline/);
  run(['create', '--offline', '--source', source, '--destination', join(source, 'nested')], /outside source/);
  const { sha256 } = run(create);
  run(create, /EEXIST/);
  await mkdir(restored);
  run(restore(sha256), /EEXIST/);
  assert.deepEqual(await readdir(restored), []);
});

test('verifies external digest and rejects tampering or unlisted media before accepting a restore', async t => {
  const { backup, restored, create, verify, restore } = await fixture(t);
  const { sha256 } = run(create);
  run(verify('a'.repeat(64)), /Manifest SHA-256/);
  await writeFile(join(backup, 'uploads', 'extra'), 'surprise');
  run(verify(sha256), /inventory/);
  await rm(join(backup, 'uploads', 'extra'));
  await writeFile(join(backup, 'uploads', 'map-1', 'original'), 'other');
  run(restore(sha256), /SHA-256/);
  assert.ok((await readdir(restored)).includes('.incomplete'));
  run(restore(sha256), /EEXIST/);
  await writeFile(join(backup, 'manifest.json'), '{}');
  run(verify(sha256), /Manifest SHA-256/);
});

test('refuses hardlinks, missing tiles, incomplete WAL, and inconsistent foreign keys', async t => {
  const { source, dir, create } = await fixture(t);
  await link(join(dir, 'original'), join(dir, 'link'));
  run(create, /linked file/);
  await rm(join(dir, 'link'));
  await rm(join(dir, 'map_files', '0', '0_0.jpeg'));
  run(create, /Missing map tile/);
  const broken = await fixture(t, { invalid: true });
  run(broken.create, /Foreign key/);
  const damaged = await fixture(t, { wal: true });
  await writeFile(join(damaged.source, 'campaigns.sqlite-wal'), 'partial');
  run(damaged.create, /Truncated/);
  const db = new DatabaseSync(join(source, 'campaigns.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM files').get().n, 1); } finally { db.close(); }
});

test('does not silently accept the remaining database after a damaged last WAL frame', async t => {
  const { source, create } = await fixture(t, { wal: true });
  const log = join(source, 'campaigns.sqlite-wal');
  const bytes = await readFile(log);
  bytes[bytes.length - 1] ^= 0x80;
  await writeFile(log, bytes);
  run(create, /WAL frames/);
});
