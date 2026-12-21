import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {databaseStateFromRetirementInspection,stateWithDatabase,migrationTransition,databaseMigrationSet,requiresOldReaders,migrationScenarios,databaseStateFromResult} from './migration-transition.mjs';
import {evidenceHash,compositionFingerprint,catalogExpansionIdentities,handoutsMigrationIdentity,lifecycleMigrationIdentity,presentationMigrationIdentity} from './validate-manifest.mjs';
import {migrationRehearsalRequest} from './migration-rehearsal.mjs';
import {validateActive,createDeploymentStore} from './deploy-state.mjs';
import {validatePublicActive} from './active-projection.mjs';
import {assertRetirementInspectionResult,retirementMigrationId} from './retirement-state.mjs';
import {retirementStateUnitFixture,retirementUnitHash as h} from './retirement-state-unit-fixture.mjs';
function ready(){const f=retirementStateUnitFixture();f.database=databaseStateFromRetirementInspection(f,f.inspection);f.retired=stateWithDatabase(f.active,f.database);return f;}
for(const retained of [true,false])test('handouts preserve the previously adopted retirement and require exact rehearsal, retained proof '+retained,()=>{
 const f=ready(),previous=structuredClone(f.retired);
 const baseline=[...previous.database.baselineMigrationSet,lifecycleMigrationIdentity,presentationMigrationIdentity];
 const installed=[...baseline,previous.database.migrationSet.at(-1)];
 previous.manifest.migrationSet=installed;
 if(retained){
  previous.database.baselineMigrationSet=baseline;previous.database.migrationSet=installed;previous.database.request.expectedCurrent=installed;
 }else delete previous.database;
 validatePublicActive(previous);
 const target=[...installed,handoutsMigrationIdentity],candidate={...f.executorManifest,migrationSet:target};
 const request=migrationRehearsalRequest({active:previous,manifest:candidate});
 assert.equal(request.kind,'handouts-after-retirement');
 assert.equal(request.retirementProofHash,previous.database?.schemaProofHash);
 assert.deepEqual(request.expectedCurrent,installed);
 assert.throws(()=>migrationRehearsalRequest({active:f.retired,manifest:candidate}));
 assert.throws(()=>migrationRehearsalRequest({active:previous,manifest:{...candidate,migrationSet:target.filter(row=>row.id!==retirementMigrationId)}}));
 const report={status:'passed',baseline:installed,target,candidateSourceCommit:request.candidateSourceCommit,candidateInputFingerprint:request.candidateInputFingerprint,
  backwardCompatible:true,rollbackWriters:'off',scenarios:migrationScenarios,checks:[{id:'atomic-ddl-ledger',status:'passed',schemaProofHash:h('7')}],retirementProofHash:request.retirementProofHash};
 const bundle={reports:{additiveMigrations:report},migrationApproval:{schemaVersion:1,mode:'additive-298-300',baseline:installed,target,compositionFingerprint:compositionFingerprint(candidate),reportHash:evidenceHash(report)}};
 const migration=migrationTransition(candidate,bundle,previous);assert.deepEqual(migration.request,request);
 const result={schemaVersion:1,status:'verified',build:{provenance:'baked',sourceCommit:request.candidateSourceCommit,inputFingerprint:request.candidateInputFingerprint},
  result:{status:'verified',releaseId:candidate.releaseId,schemaProofHash:h('7'),observedVersions:target.map(x=>x.id).sort(),applied:['308_handouts'],rollbackReadersSafe:true}};
 const plan={migration,previous,desired:{manifest:candidate}},database=databaseStateFromResult(plan,result);
 assert.deepEqual(database.retirementBaseline,previous.database);
 const rollback=stateWithDatabase(previous,database),active=stateWithDatabase({...previous,manifest:candidate},database);
 assert.equal(requiresOldReaders(rollback),true);assert.equal(requiresOldReaders(active),false);
 validatePublicActive(rollback);validatePublicActive(active);
 const next=[...target,...catalogExpansionIdentities];
 const catalog={...candidate,releaseId:'catalog-new',previousReleaseId:candidate.releaseId,migrationSet:next};
 const propose=manifest=>migrationRehearsalRequest({active,manifest});
 assert.throws(()=>propose({...catalog,migrationSet:next.slice(0,-1)}));
 assert.throws(()=>propose({...catalog,migrationSet:[...next.slice(0,-1),{...next.at(-1),checksum:h('3')}]}));
 if(!retained)assert.throws(()=>propose(catalog));
 else{
  const req2=propose(catalog);
  assert.equal(req2.kind,'catalog-after-handouts');
  assert.equal(req2.retirementProofHash,previous.database.schemaProofHash);
  const report2={...report,baseline:target,target:next};
  const bundle2={reports:{additiveMigrations:report2},migrationApproval:{...bundle.migrationApproval,baseline:target,target:next,
   compositionFingerprint:compositionFingerprint(catalog),reportHash:evidenceHash(report2)}};
  const change=migrationTransition(catalog,bundle2,active);
  const plan2={migration:change,previous:active,desired:{manifest:catalog}};
  const result2={...result,result:{...result.result,releaseId:catalog.releaseId,observedVersions:next.map(x=>x.id).sort(),applied:catalogExpansionIdentities.map(x=>x.id)}};
  const db2=databaseStateFromResult(plan2,result2);
  assert.deepEqual(db2.retirementBaseline,previous.database);
  validatePublicActive(stateWithDatabase(active,db2));
  validatePublicActive(stateWithDatabase({...active,manifest:catalog},db2));
  for(const proof of [undefined,h('0')])
   assert.throws(()=>validatePublicActive(stateWithDatabase(active,{...db2,request:{...db2.request,retirementProofHash:proof}})));
  assert.throws(()=>databaseStateFromResult(plan2,{...result2,result:{...result2.result,applied:result2.result.applied.slice(1)}}));
 }
 for(const change of [{schemaProofHash:h('9')},{applied:[retirementMigrationId]},{rollbackReadersSafe:false}])
  assert.throws(()=>databaseStateFromResult(plan,{...result,result:{...result.result,...change}}));
 for(const mutate of [s=>delete s.database.request.kind,s=>s.database.request.retirementProofHash=h('0'),s=>s.database.request.extra='private',
  ...(retained?[s=>delete s.database.retirementBaseline,s=>s.database.retirementBaseline.request.extra='private']:[])]){
  const changed=structuredClone(active);mutate(changed);assert.throws(()=>validatePublicActive(changed));
 }
});
test('recorded retirement retains prior identities, exact request and baked executor while leaving application manifest unchanged',()=>{
 const f=ready();assert.equal(validateActive(f.retired),f.retired);assert.equal(validatePublicActive(f.retired),f.retired);
 assert.deepEqual(f.database.baselineMigrationSet,f.active.database.migrationSet);assert.deepEqual(f.retired.manifest,f.active.manifest);assert.deepEqual(f.database.request,f.request);
 assert.deepEqual(databaseStateFromRetirementInspection({...f,active:f.retired},f.inspection),f.database);
 const candidate={...f.executorManifest,migrationSet:databaseMigrationSet(f.retired)};assert.equal(migrationTransition(candidate,{},f.retired).mode,'no-schema-change');
 assert.throws(()=>migrationTransition({...candidate,migrationSet:candidate.migrationSet.filter(row=>row.id!==retirementMigrationId)},{},f.retired));
 assert.throws(()=>migrationTransition({...candidate,migrationSet:[...candidate.migrationSet,{id:'999_unknown',checksum:h('a')}]},{},f.retired));
});
test('real filesystem state survives reload and cannot be rewritten by a changed receipt',t=>{
 const root=mkdtempSync(path.join(tmpdir(),'retirement-state-'));
 t.after(()=>{assert.equal(path.dirname(root),path.resolve(tmpdir()));assert(path.basename(root).startsWith('retirement-state-'));rmSync(root,{recursive:true,force:true});});
 const f=ready(),store=createDeploymentStore(root);const unlock=store.lock();store.writeActive(f.retired);unlock();assert.deepEqual(createDeploymentStore(root).active(),f.retired);
 const before=readFileSync(path.join(root,'active.json'));const changed=structuredClone(f);changed.inspection.result.receiptHash=h('a');assert.throws(()=>databaseStateFromRetirementInspection({...changed,active:store.active()},changed.inspection));assert.deepEqual(readFileSync(path.join(root,'active.json')),before);
});
for(const [name,change]of Object.entries({
 'wrong baked source':f=>{f.inspection.build.sourceCommit='c'.repeat(40);},
 'wrong baked fingerprint':f=>{f.inspection.build.inputFingerprint=h('a');},
 'unverified runtime identity':f=>{f.inspection.build.provenance='runtime';},
 'another executor manifest':f=>{f.executorManifest.components.backend.inputFingerprint=h('a');},
 'changed original retirement receipt':f=>{f.inspection.result.receiptHash=h('a');},
 'changed original SQL source':f=>{f.request.sqlSourceHash=h('a');},
 'changed previous additive proof':f=>{f.request.expectedAdditiveSchemaProofHash=h('a');},
 'missing previous additive observation':f=>{delete f.active.database;},
 'unknown observed migration':f=>{f.inspection.result.observedVersions.push('999_unknown');},
 'missing installed identity':f=>{f.inspection.result.observedVersions.pop();},
 'DDL in an inspection result':f=>{f.inspection.result.applied=[retirementMigrationId];},
 'unobserved rollback compatibility':f=>{delete f.inspection.result.rollbackReadersSafe;},
 'another operation alongside retirement':f=>{f.request.expectedCurrent.push({id:'999_unknown',checksum:h('a')});f.inspection.result.observedVersions=f.request.expectedCurrent.map(row=>row.id).sort();},
 'changed old migration checksum':f=>{f.request.expectedCurrent[0].checksum=h('a');},
 'unknown request fields':f=>{f.request.databaseURL='PRIVATE_CANARY';},
 'private field in preimage':f=>{f.request.retirement.preimages.characters.rowsText='PRIVATE_CANARY';},
 'fractional row count':f=>{f.request.retirement.preimages.characters.rows=1.5;},
 'unknown original request key':f=>{f.request.retirement.extra='PRIVATE_CANARY';},
}))test('retirement observation refuses '+name,()=>{const f=retirementStateUnitFixture();change(f);assert.throws(()=>databaseStateFromRetirementInspection(f,f.inspection));});
test('nested persisted private fields and an additive disguise fail before projection',()=>{
 for(const mutate of [s=>{s.database.password='PRIVATE_CANARY';},s=>{s.database.request.extra='PRIVATE_CANARY';},s=>{s.database.baselineMigrationSet[0].extra='PRIVATE_CANARY';},s=>{s.database.request.retirement.preimages.characters.extra='PRIVATE_CANARY';}]){const f=ready();mutate(f.retired);assert.throws(()=>validatePublicActive(f.retired));}
 const f=ready();f.active.database.migrationSet.push(f.database.migrationSet.at(-1));f.active.database.request.target=f.active.database.migrationSet;f.active.database.request.expectedCurrent=f.active.database.migrationSet;assert.throws(()=>validateActive(f.active));
});
test('later normal gameplay may make old readers unsafe without falsifying the retained structural observation',()=>{
 const f=ready();f.inspection.result.rollbackReadersSafe=false;assert.equal(assertRetirementInspectionResult(f.database,f.inspection).rollbackReadersSafe,false);
 const bad=structuredClone(f.inspection);bad.result.schemaProofHash=h('a');assert.throws(()=>assertRetirementInspectionResult(f.database,bad));
});
test('installed retirement does not classify the complete ordinary application registry as an old-format reader',()=>{
 const f=ready();assert.equal(requiresOldReaders(f.retired),false);
 const complete=structuredClone(f.retired);complete.manifest.migrationSet=databaseMigrationSet(complete);assert.equal(requiresOldReaders(complete),false);
 for(const omitted of ['298_compact_command_receipts','300_image_jobs']){
  const old=structuredClone(f.retired);old.manifest.migrationSet=old.manifest.migrationSet.filter(row=>row.id!==omitted);assert.equal(requiresOldReaders(old),true);
 }
});
