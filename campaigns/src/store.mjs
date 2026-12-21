import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function openStore(directory) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(join(directory, 'campaigns.sqlite'), { timeout: 5000 });
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (![0, 1, 2, 3, 4].includes(version)) throw Error('Unsupported campaigns database version');
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON');
    transaction(db, () => {
      if (version === 4) db.prepare('SELECT token_hash,map_id,cells FROM share_fog LIMIT 1').get();
      upgrade(db);
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function upgrade(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS campaigns (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS campaigns_owner ON campaigns(owner);
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id), parent_id TEXT,
      kind TEXT NOT NULL CHECK(kind IN ('folder','page','template','map','board','asset')),
      name TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, content TEXT NOT NULL DEFAULT '{}',
      blob TEXT, mime TEXT, size INTEGER NOT NULL DEFAULT 0, width INTEGER, height INTEGER,
      revision INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS files_campaign ON files(campaign_id, deleted);
    CREATE TABLE IF NOT EXISTS shares (
      token_hash TEXT PRIMARY KEY, campaign_id TEXT NOT NULL REFERENCES campaigns(id), file_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS share_fog (
      token_hash TEXT PRIMARY KEY NOT NULL REFERENCES shares(token_hash) ON DELETE CASCADE,
      map_id TEXT NOT NULL REFERENCES files(id), cells TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS share_fog_map ON share_fog(map_id);
    CREATE TABLE IF NOT EXISTS versions (
      file_id TEXT NOT NULL REFERENCES files(id), revision INTEGER NOT NULL, snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY(file_id, revision)
    );
    CREATE TABLE IF NOT EXISTS rolls (
      command_id TEXT NOT NULL, actor TEXT NOT NULL, file_id TEXT NOT NULL REFERENCES files(id),
      formula TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY(command_id, actor)
    );
  `);
  // Add presentation metadata without modifying content, revisions or snapshots.
  if (!db.prepare('PRAGMA table_info(files)').all().some(column => column.name === 'icon')) db.exec('ALTER TABLE files ADD COLUMN icon TEXT');
  // Structured pages keep the original kind CHECK,
  // all foreign keys and historical page snapshots intact.
  if (!db.prepare('PRAGMA table_info(files)').all().some(column => column.name === 'page_type')) {
    db.exec("ALTER TABLE files ADD COLUMN page_type TEXT CHECK(page_type IS NULL OR (kind='page' AND page_type IN ('session','treasury')))");
  }
  db.exec('CREATE INDEX IF NOT EXISTS rolls_file_time ON rolls(file_id, created_at DESC); PRAGMA user_version=4');
}

export function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = operation(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function unpack(row) {
  if (!row) return null;
  const { blob: _blob, deleted: _deleted, page_type, ...file } = row;
  return { ...file, kind: page_type || row.kind, hidden: !!row.hidden, content: JSON.parse(row.content) };
}
