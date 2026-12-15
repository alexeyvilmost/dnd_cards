import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkMigrationRegistry} from './migration-registry.mjs';
import {retiredObservedMigrationIds} from '../release/migration-transition.mjs';

const row = {id:'301_character_lifecycle', checksum:'sha256:'+'1'.repeat(64)};
const retained = {id:retiredObservedMigrationIds[0], kind:'observed-id-only', observationHash:'sha256:'+'2'.repeat(64)};
const metadata = {schemaVersion:1, versions:[row.id], additiveMigrations:[row], retiredObservedMigrationIds};
test('migration preflight distinguishes retained ledger entries from executable SQL', () => {
  assert.deepEqual(checkMigrationRegistry(metadata,[row,retained]),{registered:1,additive:1,retained:1});
  assert.throws(()=>checkMigrationRegistry({...metadata,versions:[row.id,'999_extra']},[row]),/undeclared/);
  assert.throws(()=>checkMigrationRegistry({...metadata,versions:[row.id,'302_retire_legacy_characters']},[row]),/never/);
});
test('compiled additive checksums must match the complete, unique declarations', () => {
  for (const additiveMigrations of [[],[row,row],[{...row,checksum:'sha256:'+'3'.repeat(64)}]]) {
    assert.throws(()=>checkMigrationRegistry({...metadata,additiveMigrations},[row]),/release-build-config/);
  }
});
