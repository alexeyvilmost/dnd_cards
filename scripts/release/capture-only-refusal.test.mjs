import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {evidenceHash} from './validate-manifest.mjs';
import {isCaptureOnlyRefusal,isDetailedRehearsalRefusal,validateReviewedDeploymentRefusal,assertReviewedRefusalRun} from './reviewed-deployment-refusal.mjs';
import {assertReviewedRefusalObservation,observeCaptureOnlyRefusal} from './reviewed-deployment-refusal-host.mjs';

const proof=JSON.parse(readFileSync(new URL('../../infra/reviewed-deployment-refusals/42624937941-1.json',import.meta.url),'utf8'));
const digest=b=>'sha256:'+createHash('sha256').update(b).digest('hex');

test('only the exact historical workflow can be classified as capture-only',()=>{
 assert.ok(isCaptureOnlyRefusal(validateReviewedDeploymentRefusal(proof)));
 assert.ok(!isDetailedRehearsalRefusal(proof));
 for(const mutate of [
  p=>p.failed.id++,p=>p.failed.attempt++,p=>p.failed.event='workflow_dispatch',
  p=>p.phaseHashes.pop(),p=>p.rehearsalCompletedAt=p.observedAt,
  p=>p.baseline.id++,p=>p.captureOnly.capturedAt='2026-11-09T14:00:00.001Z',
 ]){
   const cold=structuredClone(proof);mutate(cold);
   assert.throws(()=>validateReviewedDeploymentRefusal(cold));
 }
 const identity={id:proof.failed.id,runAttempt:1,controlCommit:proof.failed.controlCommit,repository:proof.repository,event:'workflow_run',conclusion:'failure'};
 const job={conclusion:'failure',started_at:'2026-11-09T13:24:02Z',completed_at:proof.failed.completedAt};
 assertReviewedRefusalRun(proof,{identity,job,now:Date.parse(proof.observedAt)+1});
 assert.throws(()=>assertReviewedRefusalRun(proof,{identity,job:{...job,started_at:'2026-11-09T13:26:00Z'},now:Date.parse(proof.observedAt)+1}));
});

test('host must retain exact capture metadata and still enforce the protected runtime hashes',()=>{
 const observed={...structuredClone(proof),activeHash:proof.baseline.activeHash,cleanupComplete:true};
 assert.equal(assertReviewedRefusalObservation(proof,observed).status,'verified-reviewed-pre-cutover-refusal');
 for(const mutate of [
  o=>o.captureOnly.pointerHash='sha256:'+'1'.repeat(64),
  o=>o.captureOnly.captureHash='sha256:'+'2'.repeat(64),
  o=>o.protectedRuntime.backend.configurationHash='sha256:'+'3'.repeat(64),
  o=>o.cleanupComplete=false,
 ]){
   const current=structuredClone(observed);mutate(current);
   assert.throws(()=>assertReviewedRefusalObservation(proof,current));
 }
});

test('capture-only host observer never restores a dump and refuses extra work receipts or drift',t=>{
 const root=realpathSync(mkdtempSync(path.join(os.tmpdir(),'boh-capture-only-test-')));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const backup=path.join(root,'backups','capture-42624937941-1'),old=path.join(root,'attempt'),rehearsal=path.join(old,'rehearsal');
 mkdirSync(backup,{recursive:true,mode:0o700});mkdirSync(rehearsal,{recursive:true,mode:0o700});
 function write(dir,file,data){const b=JSON.stringify(data)+'\n';writeFileSync(path.join(dir,file),b,{mode:0o600});return{path:file,bytes:Buffer.byteLength(b),sha256:digest(b)};}
 const config={root};
 const active={manifest:{releaseId:proof.baseline.releaseId},status:'active'};
 const actual={services:{backend:{containerId:proof.services.backend.containerId}},databaseBindingHash:proof.databaseBindingHash};
 const binding={schemaVersion:1,backendContainerId:actual.services.backend.containerId,databaseIdentityHash:actual.databaseBindingHash};
 write(backup,'active.json',active);
 const release=write(backup,'release.json',active.manifest), source=write(backup,'source-binding.json',binding);
 const pointer=write(backup,'capture-pointer.json',{captureDirectory:backup});
 const rc=write(backup,'rehearsal-config.json',{schemaVersion:1,activeStateFile:path.join(root,'active.json'),captureDirectory:backup});
 const capture=write(backup,'capture.json',{schemaVersion:1,kind:'candidate-capture',status:'captured',createdAt:proof.captureOnly.capturedAt,
    activeHash:evidenceHash(active),releaseManifestHash:evidenceHash(active.manifest),files:[
      {...release,category:'release-manifest'},{...source,category:'source-binding'},
      {path:'database.dump',category:'database',bytes:1000,sha256:'sha256:'+'d'.repeat(64)},
    ]});
 const args={config,old,active,actual,proof};
 assert.deepEqual(observeCaptureOnlyRefusal(args),{captureHash:capture.sha256,sourceBindingHash:source.sha256,pointerHash:pointer.sha256,
  rehearsalConfigHash:rc.sha256,capturedAt:proof.captureOnly.capturedAt});
 write(rehearsal,'input.json',{});
 assert.throws(()=>observeCaptureOnlyRefusal(args));rmSync(path.join(rehearsal,'input.json'));
 write(backup,'restore-report.json',{});
 assert.throws(()=>observeCaptureOnlyRefusal(args));rmSync(path.join(backup,'restore-report.json'));
 write(backup,'source-binding.json',{...binding,databaseIdentityHash:'sha256:'+'c'.repeat(64)});
 assert.throws(()=>observeCaptureOnlyRefusal(args));
});
