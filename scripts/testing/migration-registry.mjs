import {assertExecutableMigrationRegistry} from '../release/migration-transition.mjs';
import {additiveMigrationIDs, validateMigrationSet} from '../release/validate-manifest.mjs';

// Offline comparison only. The declared set is used to check the shape of the
// retained entries, never as evidence of what is installed on a real server.
export function checkMigrationRegistry(metadata, declared) {
  validateMigrationSet(declared);
  assertExecutableMigrationRegistry(metadata, declared, declared);
  const expected = new Map(declared.filter(row => additiveMigrationIDs.has(row.id))
    .map(row => [row.id, row.checksum]));
  const embedded = metadata.additiveMigrations;
  if (!Array.isArray(embedded) || embedded.length !== expected.size
    || new Set(embedded.map(row => row.id)).size !== expected.size) {
    throw Error('Additive migration registry differs from infra/release-build-config.json');
  }
  for (const {id, checksum} of embedded) {
    if (!expected.has(id) || expected.get(id) !== checksum || !metadata.versions.includes(id)) {
      throw Error(`Migration ${id} differs from infra/release-build-config.json`);
    }
  }
  return {registered: metadata.versions.length, additive: embedded.length, retained: declared.length - metadata.versions.length};
}
