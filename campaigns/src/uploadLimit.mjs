import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { assert } from './content.mjs';

async function sizeOfTree(directory) {
  let total = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isFile()) total += (await stat(path)).size;
    if (entry.isDirectory()) total += await sizeOfTree(path);
  }
  return total;
}

// This service has one writer per data volume. Count existing files, including
// retained originals and tiles, once on startup, then account for each commit.
export async function uploadLimit(directory, rawLimit) {
  if (rawLimit == null || rawLimit === '') return null;
  const limit = Number(rawLimit);
  if (!/^\d+$/.test(rawLimit) || !Number.isSafeInteger(limit) || limit <= 0) {
    throw new Error('CAMPAIGNS_MAX_TOTAL_UPLOAD_BYTES must be a positive integer');
  }
  let used = await sizeOfTree(directory);
  const check = bytes => assert(used + bytes <= limit, 'Общее хранилище кампаний заполнено', 413);
  return {
    check, measure: sizeOfTree,
    commit(bytes) { check(bytes); used += bytes; },
    get remaining() { return Math.max(0, limit - used); },
  };
}
