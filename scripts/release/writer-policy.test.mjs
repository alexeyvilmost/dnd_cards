// Unit-only fabricated observations: these never authorize OCI or deployment.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateManifest,writerPolicy,validateWriterTransition,lifecycleWriterExpansion,lifecycleMigrationIdentity,compositionFingerprint,evidenceHash,assertReleaseReady,writerCompatibilityOutcomes} from './validate-manifest.mjs';
import {planDeployment} from './deploy-state.mjs';
import {attachUnitRehearsal} from './unit-rehearsal-fixture.mjs';
import {unitWriterTrace} from './unit-writer-trace-fixture.mjs';
import {writerTraceBinding} from './writer-traces.mjs';
import {pair,off,on,manifest,refresh,hash} from './writer-policy-unit-fixture.mjs';
import {retirementStateUnitFixture} from './retirement-state-unit-fixture.mjs';
import {retirementDatabaseStateFromInspection} from './retirement-state.mjs';
import {writerCompatibilityRequirements} from './validate-manifest.mjs';
import {retirementWriterBaseline} from './candidate-rehearsal.mjs';
import {presentationWriterExpansion,presentationMigrationIdentity,handoutsWriterExpansion,handoutsMigrationIdentity,validateMigrationSet} from './validate-manifest.mjs';
import {assertMigrationWriterPolicy} from './writer-environment.mjs';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {catalogExpansionIdentities, catalogWriterExpansion} from './validate-manifest.mjs';

test('catalog history and the spell receipt require all approved sources on the complete unchanged 308 baseline',()=>{
 const text=name=>readFileSync(new URL('../../backend/migrations/'+name,import.meta.url),'utf8').replaceAll('\r\n','\n');
 const sources=[text('catalog_versions_309.go'),text('scenario_spells_310.go')+'\n--reviewed-spells--\n'+text('data/scenario-spells-repair.json'),text('private_copies_311.go')];
 assert.deepEqual(catalogExpansionIdentities.map(r=>r.checksum),sources.map(src=>'sha256:'+createHash('sha256').update(src).digest('hex')));
 const {active,candidate}=pair(on,on),previous=active.manifest;
 candidate.migrationSet=JSON.parse(readFileSync(new URL('../../infra/release-build-config.json',import.meta.url),'utf8')).migrationSet;
 previous.migrationSet=candidate.migrationSet.slice(0,-catalogExpansionIdentities.length);
 assert.ok(catalogWriterExpansion(candidate,previous));
 assert.deepEqual(validateWriterTransition(candidate,previous),on);
 const plan={previous:active,desired:{manifest:candidate},migration:{mode:'additive-298-300',approvalHash:hash('a'),added:catalogExpansionIdentities,baseline:previous.migrationSet,target:candidate.migrationSet}};
 const env=['DB_COMPACT_RECEIPTS=1','DB_FROZEN_CATALOGS=0','IMAGE_JOBS_ENABLED=1'];
 assertMigrationWriterPolicy(env,plan);
 const partial=structuredClone(plan);partial.migration.added.pop();assert.throws(()=>assertMigrationWriterPolicy(env,partial));
 for(const change of [m=>m.migrationSet.pop(),m=>m.migrationSet.splice(-2,1),m=>m.migrationSet.at(-1).checksum=hash('f'),
  m=>m.migrationSet.splice(-3,1),m=>m.migrationSet[0].id='other',m=>m.writerPolicy.imageJobs=false]){
  const bad=structuredClone(candidate);change(bad);assert.throws(()=>validateWriterTransition(bad,previous));
 }
});

test('only the exact handouts source can expand an adopted writer baseline without changing formats',()=>{
 const source=readFileSync(new URL('../../backend/migrations/handouts_308.go',import.meta.url),'utf8').replaceAll('\r\n','\n');
 const config=JSON.parse(readFileSync(new URL('../../infra/release-build-config.json',import.meta.url),'utf8'));
 assert.equal(handoutsMigrationIdentity.checksum,'sha256:'+createHash('sha256').update(source).digest('hex'));
 assert.deepEqual(config.migrationSet.find(row=>row.id==='308_handouts'),handoutsMigrationIdentity);
 const f=pair(on,on),previous=structuredClone(f.active.manifest),candidate=structuredClone(f.candidate);
 previous.migrationSet=config.migrationSet.slice(0,config.migrationSet.findIndex(row=>row.id==='308_handouts'));
 candidate.migrationSet=[...previous.migrationSet,{...handoutsMigrationIdentity}];
 assert.ok(handoutsWriterExpansion(candidate,previous));
 assert.deepEqual(validateWriterTransition(candidate,previous),on);
 const plan={previous:{manifest:previous},desired:{manifest:candidate},migration:{mode:'additive-298-300',approvalHash:hash('a'),added:[handoutsMigrationIdentity],baseline:previous.migrationSet,target:candidate.migrationSet}};
 const env=['DB_COMPACT_RECEIPTS=1','DB_FROZEN_CATALOGS=0','IMAGE_JOBS_ENABLED=1'];
 assertMigrationWriterPolicy(env,plan);
 const bad=structuredClone(plan);bad.migration.added[0].checksum=hash('f');assert.throws(()=>assertMigrationWriterPolicy(env,bad));
 for(const mutate of [m=>m.migrationSet.at(-1).checksum=hash('f'),m=>m.migrationSet.splice(-2,1),m=>m.migrationSet.push({id:'309_unreviewed',checksum:hash('f')}),m=>m.writerPolicy.imageJobs=false]){
  const changed=structuredClone(candidate);mutate(changed);assert.throws(()=>validateWriterTransition(changed,previous));
 }
 assert.throws(()=>validateMigrationSet([{...handoutsMigrationIdentity,checksum:hash('f')}]));
 assert.throws(()=>validateMigrationSet([{id:'308_handouts',kind:'observed-id-only',observationHash:hash('f')}]));
});

test('presentation expansion binds complete standalone DDL and retains writer proofs and history',()=>{
 const sql=readFileSync(new URL('../../backend/migrations/catalog_presentation_schema_307.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
 const executor=readFileSync(new URL('../../backend/migrations/catalog_presentation_schema_307.go',import.meta.url),'utf8').replaceAll('\r\n','\n');
 assert.equal(presentationMigrationIdentity.checksum,'sha256:'+createHash('sha256').update(executor+'\n--embedded-ddl--\n'+sql).digest('hex'));
 const f=pair(on,on),previous=structuredClone(f.active.manifest),candidate=structuredClone(f.candidate);
 previous.migrationSet.push({...lifecycleMigrationIdentity});candidate.migrationSet=structuredClone(previous.migrationSet);candidate.migrationSet.push({...presentationMigrationIdentity});
 assert.equal(presentationWriterExpansion(candidate,previous),true);
 assert.deepEqual(validateWriterTransition(candidate,previous),on);
 const plan={previous:{manifest:previous},desired:{manifest:candidate},migration:{mode:'additive-298-300',approvalHash:hash('a'),added:[presentationMigrationIdentity],baseline:previous.migrationSet,target:candidate.migrationSet}};
 const env=['DB_COMPACT_RECEIPTS=1','DB_FROZEN_CATALOGS=0','IMAGE_JOBS_ENABLED=1'];
 assertMigrationWriterPolicy(env,plan);
 const badPlan=structuredClone(plan);badPlan.migration.added[0].checksum=hash('0');assert.throws(()=>assertMigrationWriterPolicy(env,badPlan));
 for(const mutate of [m=>m.migrationSet.at(-1).checksum=hash('f'),m=>m.migrationSet.push({id:'308_unreviewed',checksum:hash('f')}),m=>m.migrationSet[0].checksum=hash('f'),m=>m.writerPolicy.imageJobs=false,m=>m.supportedWorldSchemaVersions=[6]]) {
  const bad=structuredClone(candidate);mutate(bad);assert.throws(()=>validateWriterTransition(bad,previous));
 }
 assert.throws(()=>planDeployment(candidate,f.bundle,f.active),/evidence|rehearsal|fingerprint|previous|migration/i);
});
test('absent policy preserves historical fingerprint, eight-stage receipt and manifest bytes',()=>{
 const f=pair(off);delete f.candidate.writerPolicy;f.bundle.rehearsalReceipt.checks.pop();f.bundle.rehearsalReceipt.compositionFingerprint=compositionFingerprint(f.candidate);refresh(f.candidate,f.bundle);
 const bytes=JSON.stringify(f.candidate);
 // Captured by the unmodified predecessor validator, not this implementation.
 assert.equal(compositionFingerprint(f.candidate),'sha256:3e6091d9c6f86108773efa1863d8027d246f7640dc4b801b520a3b48a5e83ae8');
 assert.deepEqual(writerPolicy(f.candidate),off);assertReleaseReady(f.candidate,f.bundle);
 assert.equal(JSON.stringify(f.candidate),bytes);assert.equal(f.bundle.rehearsalReceipt.checks.length,8);
});
test('explicit policy is exact, fingerprinted and rejects unknown fields, types or frozen ON',()=>{
 const old=manifest(),explicit={...old,writerPolicy:off};assert.notEqual(compositionFingerprint(explicit),compositionFingerprint(old));
 for(const policy of [null,true,{}, {...off,imageJobs:'true'},{...off,frozenCatalogs:true},{...off,other:false}])assert.throws(()=>validateManifest({...old,writerPolicy:policy}));
 assert.deepEqual(writerPolicy(explicit),off);const clone=writerPolicy(explicit);clone.imageJobs=true;assert.equal(explicit.writerPolicy.imageJobs,false);
});
test('enabled policy rejects legacy adoption, schema changes and missing exact additive identities',()=>{
 const f=pair();assert.throws(()=>validateWriterTransition({...f.candidate,previousReleaseId:null},null),/legacy adoption/);
 for(const mutate of [m=>{m.migrationSet.pop();},m=>{m.migrationSet[0].checksum=hash('e');},m=>{m.supportedWorldSchemaVersions=[6];}]){
  const candidate=structuredClone(f.candidate);mutate(candidate);assert.throws(()=>validateWriterTransition(candidate,f.active.manifest),/same schema/);
 }
 for(const id of ['298_compact_command_receipts','300_image_jobs']){const candidate=structuredClone(f.candidate),previous=structuredClone(f.active.manifest);candidate.migrationSet=candidate.migrationSet.filter(row=>row.id!==id);previous.migrationSet=structuredClone(candidate.migrationSet);assert.throws(()=>validateWriterTransition(candidate,previous),/298\/300/);}
});
test('enabled writer declaration may acknowledge only an exactly recorded retirement',()=>{
 const s=retirementStateUnitFixture(),retired={...s.active,database:retirementDatabaseStateFromInspection(s,s.inspection)},f=pair(on,on,on,retired);
 f.candidate.migrationSet=structuredClone(retired.database.migrationSet);
 assert.throws(()=>validateWriterTransition(f.candidate,f.active.manifest),/same schema/);
 assert.deepEqual(validateWriterTransition(f.candidate,f.active.manifest,f.active),on);
 const input={active:f.active,activeHash:evidenceHash(f.active)},fields=retirementWriterBaseline(input);
 assert.deepEqual(fields.retirementActive,f.active);assert.notEqual(fields.retirementActive,f.active);
 f.check.compositionFingerprint=compositionFingerprint(f.candidate);
 assert.ok(writerCompatibilityRequirements(f.candidate,{...f.bundle,...fields},f.check).length>0);
 for(const mutate of [x=>x.candidate.migrationSet.push({id:'999',checksum:hash('9')}),x=>x.candidate.migrationSet[0].checksum=hash('9'),x=>x.candidate.workerProtocolVersion++,x=>x.candidate.supportedWorldSchemaVersions=[6],x=>x.active.database.approvalHash='bad',x=>x.active.manifest.releaseId='changed']){
  const bad=structuredClone(f);mutate(bad);assert.throws(()=>validateWriterTransition(bad.candidate,bad.bundle.previousManifest,bad.active));
 }
 const badBundle={...f.bundle,...fields,rehearsalReceipt:{...f.bundle.rehearsalReceipt,activeHash:hash('0')}};assert.throws(()=>writerCompatibilityRequirements(f.candidate,badBundle,f.check),/actual rehearsal/);
 assert.throws(()=>retirementWriterBaseline({...input,activeHash:hash('0')}));
 assert.deepEqual(retirementWriterBaseline({active:s.active}),{});
});
test('new policy cannot reuse a historical eight-stage OFF receipt',()=>{
 const f=pair();f.bundle.rehearsalReceipt.checks.pop();refresh(f.candidate,f.bundle);assert.throws(()=>assertReleaseReady(f.candidate,f.bundle),/rehearsal/);
});
test('only the exact lifecycle expansion can retain enabled writers, never approves deployment without fresh proofs',()=>{
 const f=pair(on,on),candidate=structuredClone(f.candidate),previous=f.active.manifest;
 candidate.migrationSet.push({...lifecycleMigrationIdentity});
 assert.equal(lifecycleWriterExpansion(candidate,previous),true);
 assert.deepEqual(validateWriterTransition(candidate,previous),on);
 assert.throws(()=>planDeployment(candidate,f.bundle,f.active),/evidence|rehearsal|fingerprint/i);
 for(const mutate of [
  m=>{m.migrationSet.at(-1).checksum=hash('f');},
  m=>{m.migrationSet.at(-1).id='302_unreviewed';},
  m=>{m.migrationSet.push({id:'302_unreviewed',checksum:hash('f')});},
  m=>{m.migrationSet[0].checksum=hash('f');},
  m=>{m.writerPolicy.imageJobs=false;},
  m=>{m.supportedWorldSchemaVersions=[6];},
 ]){const bad=structuredClone(candidate);mutate(bad);assert.throws(()=>validateWriterTransition(bad,previous));}
 const offPrior={...previous,writerPolicy:off};assert.equal(lifecycleWriterExpansion(candidate,offPrior),false);
 const changedBoth=structuredClone(previous);changedBoth.migrationSet.push({...lifecycleMigrationIdentity});
 assert.equal(lifecycleWriterExpansion(candidate,changedBoth),false);
});
test('new policy binds complete actual candidate and previous image/launch observations',()=>{
 const f=pair();assertReleaseReady(f.candidate,f.bundle);
 for(const mutate of [f=>{f.check.previous.identities.backend.inputFingerprint=hash('f');},f=>{f.check.previous.images.backend='other@'+hash('a');},f=>{f.check.previous.identities.frontend.releaseId='wrong';},f=>{f.check.previous.state.instances.backend.releaseId='wrong';},f=>{f.check.candidate.identities.backend.readerCapabilities=[];},f=>{f.check.writerPolicy.imageJobs=false;},f=>{f.check.compositionFingerprint=hash('e');},f=>{f.check.outcomes.pop();},f=>{f.check.outcomes[0].traceHash='unbound';}]){
  const bad=pair();mutate(bad);refresh(bad.candidate,bad.bundle);assert.throws(()=>assertReleaseReady(bad.candidate,bad.bundle));
 }
});
test('missing, malformed and dropped readers fail even when OFF',()=>{
 for(const mutate of [f=>{delete f.check.previous.identities.backend.readerCapabilities;},f=>{f.check.previous.identities.backend.readerCapabilities=null;},f=>{f.check.previous.identities.backend.readerCapabilities=['receipt-v1','receipt-v1'];},f=>{f.bundle.identities.frontend.readerCapabilities=[];f.check.candidate.identities=structuredClone(f.bundle.identities);f.bundle.rehearsalReceipt.checks.find(row=>row.id==='image-contract').identities=structuredClone(f.bundle.identities);}]){
  const bad=pair(off,on);mutate(bad);refresh(bad.candidate,bad.bundle);assert.throws(()=>assertReleaseReady(bad.candidate,bad.bundle));
 }
 const bad=pair(off,off);bad.check.previous.identities.backend.readerCapabilities.push('future-reader-v1');refresh(bad.candidate,bad.bundle);assert.throws(()=>assertReleaseReady(bad.candidate,bad.bundle),/cannot be removed/);
});
test('explicit OFF descendants cannot drop the policy contract',()=>{
 const f=pair(off,off);delete f.candidate.writerPolicy;assert.throws(()=>validateWriterTransition(f.candidate,f.active.manifest),/cannot disappear/);
});
test('policy-only ON and OFF replacements restart only backend and preserve other launch identities',()=>{
 for(const [policy,prior] of [[on,off],[off,on]]){
  const f=pair(policy,prior),plan=planDeployment(f.candidate,f.bundle,f.active);
  assert.deepEqual(plan.changed,['backend']);assert.deepEqual(plan.desired.instances.backend,{releaseId:'next',releaseCommit:'b'.repeat(40)});
  assert.deepEqual(plan.desired.instances.frontend,f.active.instances.frontend);assert.deepEqual(plan.desired.instances.rulesWorker,f.active.instances.rulesWorker);
  assert.deepEqual(plan.previous,f.active);assert.deepEqual(plan.desired.manifest.components,f.active.manifest.components);
 }
});
test('absent OFF to explicit OFF adds evidence but does not restart an unchanged backend',()=>{
 const f=pair(off);assert.deepEqual(planDeployment(f.candidate,f.bundle,f.active).changed,[]);
});
test('single writer policy requires its own cross-image outcomes plus restore and rollback',()=>{
 for(const policy of [{...off,compactReceipts:true},{...off,imageJobs:true}]){
  const f=pair(policy,off,policy);assertReleaseReady(f.candidate,f.bundle);
  f.check.outcomes.pop();refresh(f.candidate,f.bundle);assert.throws(()=>assertReleaseReady(f.candidate,f.bundle),/outcomes required/);
 }
});
test('ON to OFF to OFF still requires proofs for formats retained in the verified reader lineage',()=>{
 const first=pair(off,on);assertReleaseReady(first.candidate,first.bundle);
 const active=planDeployment(first.candidate,first.bundle,first.active).desired;
 const second=pair(off,undefined,on,active);
 assert.deepEqual(second.candidate.writerPolicy,off);assert.deepEqual(second.bundle.previousManifest.writerPolicy,off);
 second.check.outcomes=[];refresh(second.candidate,second.bundle);
 assert.throws(()=>assertReleaseReady(second.candidate,second.bundle),/outcomes required/);
 second.check.outcomes=second.check.traces.map(trace=>({id:trace.outcomeId,status:'passed',traceHash:evidenceHash(trace)}));refresh(second.candidate,second.bundle);
 assertReleaseReady(second.candidate,second.bundle);
 second.check.outcomes[0].status='failed';refresh(second.candidate,second.bundle);
 assert.throws(()=>assertReleaseReady(second.candidate,second.bundle),/outcomes required/);
});
