// Bounded source-controlled recovery evidence for a reviewed rehearsal refusal.
// It never declares the failed workflow successful or authorizes a cutover.
import assert from 'node:assert/strict';
import {readFileSync,lstatSync,realpathSync,existsSync} from 'node:fs';
import path from 'node:path';import {fileURLToPath}from'node:url';
import {evidenceHash,candidateRehearsalStages,rehearsalStages,compositionFingerprint}from'./validate-manifest.mjs';
const positive=n=>Number.isSafeInteger(n)&&n>0,sha=/^[a-f0-9]{40}$/,hash=/^sha256:[a-f0-9]{64}$/;
const date=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s;
const fields=['schemaVersion','kind','status','observedAt','repository','failed','baseline','candidateManifestHash','failedReleaseId','hostConfigHash','transferHash','rehearsalHash','rehearsalRunId','rehearsalCompletedAt','phaseHashes','retained','operations','services','protectedRuntime','databaseBindingHash','routingSecurityHash','cleanup','readOnly','sqlQueries','serviceReplacements','providerRequests'];
export const completedRestoreRefusalKind='reviewed-followon-completed-restore-refusal-audit';
export function isCompletedRestoreRefusal(proof){return proof?.kind===completedRestoreRefusalKind;}
export const preCaptureRefusalKind='reviewed-followon-pre-capture-refusal-audit';
export function isPreCaptureRefusal(proof){return proof?.kind===preCaptureRefusalKind;}
export const captureOnlyRefusalKind='reviewed-followon-capture-only-refusal-audit';
export function isCaptureOnlyRefusal(proof){return proof?.kind===captureOnlyRefusalKind;}
export function isDetailedRehearsalRefusal(proof){return [2,3].includes(proof?.schemaVersion)&&!isCompletedRestoreRefusal(proof)&&!isPreCaptureRefusal(proof)&&!isCaptureOnlyRefusal(proof);}
function validateCaptureOnly(proof){
 // Exact, independently reviewed attempts only. Neither an empty directory
 // nor a timing file is a general reason to disregard a failed deployment.
 assert.equal(proof.repository,'alexeyvilmost/dnd_cards');
 assert.equal(proof.baseline?.attempt,1);
 const e=proof.captureOnly,keys=['captureHash','sourceBindingHash','pointerHash','rehearsalConfigHash'];
 if(proof.failed?.id===49683436870){
  assert.deepEqual(proof.failed,{id:49683436870,attempt:1,event:'workflow_run',
    controlCommit:'c8b17824abc083de9fe31767561d74e07ced66aa',completedAt:'2026-12-16T00:31:10Z'});
  assert.equal(proof.failedReleaseId,'candidate-c8b17824abc0-3797191c571c');
  assert.equal(proof.baseline.id,49565442035);
  assert.equal(proof.baseline.controlCommit,'d72462da6f58413950af87363dcb784ecd9dd988');
  assert.equal(proof.baseline.releaseId,'candidate-d72462da6f58-75ca9e34e8d7');
  assert.equal(e?.timingsHash,'sha256:24c5913886c28a0dbc0b28277cd42993583c4639ce4c55c6c59cbbd4710c40ec');
  keys.push('timingsHash');
 }else{
  assert.deepEqual(proof.failed,{id:42624937941,attempt:1,event:'workflow_run',
    controlCommit:'01a8864d7e17405337badcae4dd1932fd53b7b27',completedAt:'2026-11-09T13:27:28Z'});
  assert.equal(proof.failedReleaseId,'candidate-01a8864d7e17-775b06037bb9');
  assert.equal(proof.baseline.id,38707390820);
  assert.equal(proof.baseline.releaseId,'candidate-6f192fe1f4ae-1e423693686d');
 }
 assert.deepEqual(Object.keys(e??{}).sort(),[...keys,'capturedAt'].sort());
 for(const key of keys)assert.match(e[key],hash);
 assert.ok(date(e.capturedAt)&&Date.parse(e.capturedAt)<=Date.parse(proof.failed.completedAt));
 assert.equal(proof.phaseHashes?.length,6);
}
function validateRehearsalFailure(failure){
 assert.deepEqual(Object.keys(failure??{}).sort(),['stage','completedChecks','inputHash','captureHash','cleanupResourceCount'].sort());
 const stages=[...candidateRehearsalStages,'writer-compatibility'],index=stages.indexOf(failure.stage);
 assert.ok(index>=0||failure.stage==='start');assert.deepEqual(failure.completedChecks,index>=0?stages.slice(0,index):[]);
 for(const key of ['inputHash','captureHash'])assert.match(failure[key],hash);
 assert.ok(Number.isSafeInteger(failure.cleanupResourceCount)&&failure.cleanupResourceCount>=0&&failure.cleanupResourceCount<=256);
}
// This exact refusal predates the transactional version-ID fix in 309/310.
// The proof commits to every transfer byte and both manifest identities.
// Only its historical observation uses the original composition fingerprint.
// The deployment and writer gates must still reject the old checksums.
export function isArchivedCatalogRefusal(proof){
 if(proof.failed?.id!==50786083623)return false;
 assert.equal(evidenceHash(proof),'sha256:c7335c1dfca6c7fdfdc0ed4784ca8471f4b703c87b3c915db36bdf167ed4fc8c');
 return true;
}
export function assertReviewedRehearsalRefusal(proof,{candidate,input,capture,report,inputHash,captureHash}){
 validateReviewedDeploymentRefusal(proof);assert.ok(isDetailedRehearsalRefusal(proof));
 assert.equal(inputHash,proof.rehearsalFailure.inputHash);assert.equal(captureHash,proof.rehearsalFailure.captureHash);
 assert.equal(evidenceHash(candidate.manifest),proof.candidateManifestHash);assert.equal(evidenceHash(input.manifest),proof.candidateManifestHash);
 assert.equal(input.candidateHash,evidenceHash(candidate));assert.equal(input.activeHash,proof.baseline.activeHash);assert.equal(evidenceHash(input.active),proof.baseline.activeHash);
 assert.equal(input.backupHash,evidenceHash(input.backup));assert.equal(input.backup.releaseManifestHash,proof.baseline.manifestHash);
 assert.equal(capture.schemaVersion,1);assert.equal(capture.kind,'candidate-capture');assert.equal(capture.status,'captured');assert.equal(capture.activeHash,proof.baseline.activeHash);assert.equal(capture.releaseManifestHash,proof.baseline.manifestHash);assert.equal(capture.createdAt,input.backup.createdAt);
 assert.equal(report.schemaVersion,1);assert.equal(report.kind,'candidate-rehearsal');assert.equal(report.execution,'docker');assert.equal(report.status,'failed');assert.equal(report.failure,'candidate-rehearsal-failed');
 for(const key of ['candidateHash','activeHash','backupHash'])assert.equal(report[key],input[key]);
 const fingerprint=isArchivedCatalogRefusal(proof)
  ?'sha256:374864ca44b0773c01bcd63420ad29bb8ee3f2dfc00715bc01e6d6e639e53c8f'
  :compositionFingerprint(candidate.manifest);
 assert.equal(report.compositionFingerprint,fingerprint);assert.equal(input.compositionFingerprint,report.compositionFingerprint);
 assert.equal(report.releaseId,proof.failedReleaseId);assert.equal(report.runId,proof.rehearsalRunId);assert.equal(report.completedAt,proof.rehearsalCompletedAt);
 assert.ok(date(report.startedAt)&&Date.parse(report.startedAt)<=Date.parse(report.completedAt)&&Date.parse(capture.createdAt)<=Date.parse(report.startedAt));
 const stage=proof.rehearsalFailure.stage,index=rehearsalStages(candidate.manifest).indexOf(stage);assert.ok(index>=0||stage==='start');
 assert.equal(report.failureStage,stage);assert.deepEqual(report.checks.map(c=>c.id),proof.rehearsalFailure.completedChecks);assert.ok(report.checks.every(c=>c.status==='passed'));
 assert.equal(report.cleanup.status,'stopped');assert.deepEqual(report.cleanup.errors,[]);assert.equal(report.cleanup.resourceCount,proof.rehearsalFailure.cleanupResourceCount);
 return proof.rehearsalFailure;
}
const expiryFields=['captureHash','backupFileHash','inputHash','restoreReportHash','restoreRehearsalHash','collectorCodeHash','backupCodeHash','capturedAt','restoreReportWrittenAt','maximumAgeMs','ownedResourcesStopped','rehearsalReceiptAbsent','verifiedBackupReceiptAbsent','legacyFreshnessRefused'];
function validateExpiry(proof){
 const e=proof.expiry;assert.deepEqual(Object.keys(e??{}).sort(),[...expiryFields].sort());
 for(const key of expiryFields.filter(k=>k.endsWith('Hash')))assert.match(e[key],hash);
 assert.ok(date(e.capturedAt)&&date(e.restoreReportWrittenAt));assert.equal(e.maximumAgeMs,30*60_000);
 assert.ok(Date.parse(e.restoreReportWrittenAt)-Date.parse(e.capturedAt)>e.maximumAgeMs);
 assert.ok(Date.parse(e.restoreReportWrittenAt)<=Date.parse(proof.failed.completedAt));
 assert.equal(e.ownedResourcesStopped,19);
 for(const key of ['rehearsalReceiptAbsent','verifiedBackupReceiptAbsent','legacyFreshnessRefused'])assert.equal(e[key],true);
 assert.equal(proof.phaseHashes.length,6);
}
export function reviewedRefusalPhaseScripts(proof){
 if(isPreCaptureRefusal(proof)){assert.equal(proof.phaseHashes?.length,4);return ['release-publication.mjs','deployment-handoff.mjs','automatic-release.mjs','reviewed-deployment-refusal-host.mjs'];}
 const scripts=['release-publication.mjs','deployment-handoff.mjs','automatic-release.mjs','prepare-host-release.mjs','candidate-rehearsal.mjs'];
 assert.ok([5,6].includes(proof.phaseHashes?.length),'Reviewed refusal must stop at candidate rehearsal');
 if(proof.phaseHashes.length===6)scripts.splice(3,0,'reviewed-deployment-refusal-host.mjs');
 return scripts;
}
export function validateReviewedDeploymentRefusal(proof){
 const completed=isCompletedRestoreRefusal(proof),preCapture=isPreCaptureRefusal(proof),captureOnly=isCaptureOnlyRefusal(proof),detailed=isDetailedRehearsalRefusal(proof),withoutRehearsal=fields.filter(f=>!['rehearsalHash','rehearsalRunId','rehearsalCompletedAt'].includes(f)),expectedFields=preCapture?withoutRehearsal:captureOnly?[...withoutRehearsal,'captureOnly']:completed?[...withoutRehearsal,'expiry']:detailed?[...fields,'rehearsalFailure']:fields;
 const rerun=proof?.schemaVersion===3;
 assert.deepEqual(Object.keys(proof??{}).sort(),[...expectedFields].sort());assert.equal(proof.schemaVersion,(preCapture||captureOnly)?3:detailed?(rerun?3:2):1);assert.equal(proof.kind,preCapture?preCaptureRefusalKind:captureOnly?captureOnlyRefusalKind:completed?completedRestoreRefusalKind:'reviewed-followon-pre-cutover-refusal-audit');assert.equal(proof.status,'passed');
 if(detailed)validateRehearsalFailure(proof.rehearsalFailure);
 if(captureOnly)validateCaptureOnly(proof);
 assert.match(proof.repository,/^[\w.-]+\/[\w.-]+$/);assert.ok(date(proof.observedAt));
 assert.deepEqual(Object.keys(proof.failed).sort(),['id','attempt','controlCommit','completedAt',...(rerun?['event']:[])].sort());assert.ok(positive(proof.failed.id));if(rerun){assert.ok(positive(proof.failed.attempt));assert.ok(['workflow_dispatch','workflow_run'].includes(proof.failed.event));}else assert.equal(proof.failed.attempt,1);assert.match(proof.failed.controlCommit,sha);assert.ok(Number.isFinite(Date.parse(proof.failed.completedAt)));assert.ok(Date.parse(proof.failed.completedAt)<=Date.parse(proof.observedAt));
 assert.deepEqual(Object.keys(proof.baseline).sort(),['id','attempt','controlCommit','releaseId','manifestHash','activeHash'].sort());assert.ok(positive(proof.baseline.id)&&proof.baseline.id!==proof.failed.id);if(rerun)assert.ok(positive(proof.baseline.attempt));else assert.equal(proof.baseline.attempt,1);assert.match(proof.baseline.controlCommit,sha);assert.match(proof.baseline.releaseId,/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
 for(const key of ['manifestHash','activeHash'])assert.match(proof.baseline[key],hash);
 for(const key of ['candidateManifestHash','hostConfigHash','transferHash',...(completed||preCapture||captureOnly?[]:['rehearsalHash']),'databaseBindingHash','routingSecurityHash'])assert.match(proof[key],hash);
 assert.match(proof.failedReleaseId,/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);assert.notEqual(proof.failedReleaseId,proof.baseline.releaseId);
 if(completed)validateExpiry(proof);else if(!preCapture&&!captureOnly){assert.match(proof.rehearsalRunId,/^[a-f0-9-]{36}$/);assert.ok(date(proof.rehearsalCompletedAt)&&Date.parse(proof.rehearsalCompletedAt)<=Date.parse(proof.failed.completedAt));}
 assert.deepEqual(proof.phaseHashes.map(r=>r.file),reviewedRefusalPhaseScripts(proof).map((_,i)=>'phase-'+String(i+1).padStart(2,'0')+'.json'));
 assert.deepEqual(proof.retained.map(r=>r.file),['state.json','compose.env','compose.prod.yml','Caddyfile','compose.runtime.json']);
 for(const rows of [proof.phaseHashes,proof.retained,proof.operations]){assert.ok(Array.isArray(rows)&&new Set(rows.map(r=>r.file)).size===rows.length);for(const r of rows){assert.deepEqual(Object.keys(r).sort(),['file','sha256']);if(rerun&&rows===proof.operations){assert.ok(typeof r.file==='string'&&r.file.length<=512);assert.ok(r.file.split('/').every(p=>/^[A-Za-z0-9_.-]+$/.test(p)&&p!=='.'&&p!=='..'));}else assert.match(r.file,/^[A-Za-z0-9_.-]+$/);assert.match(r.sha256,hash);}}
 assert.deepEqual(Object.keys(proof.services).sort(),['backend','frontend','rulesWorker']);for(const row of Object.values(proof.services)){assert.equal(row.healthy,true);assert.match(row.containerId,/^[a-f0-9]{64}$/);assert.match(row.imageDigest,/^[^\s@]+@sha256:[a-f0-9]{64}$/);assert.equal(row.identity?.provenance,'baked');assert.match(row.identity.sourceCommit,sha);}
 assert.deepEqual(Object.keys(proof.protectedRuntime).sort(),['backend','rulesWorker']);for(const row of Object.values(proof.protectedRuntime)){assert.match(row.containerId,/^[a-f0-9]{64}$/);for(const key of ['configurationHash','mountsHash','databaseBindingHash'])assert.match(row[key],hash);}
 assert.deepEqual(proof.cleanup,{remainingOwnedResources:0,validatorStopped:true,dockerAuthRemoved:true,deploymentJournalCreated:false,deployLockPresent:false,operatorApplicationMutations:0});assert.equal(proof.readOnly,true);for(const key of ['sqlQueries','serviceReplacements','providerRequests'])assert.equal(proof[key],0);
 return proof;
}
export function loadReviewedDeploymentRefusal({id,attempt,repository,controlRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..')}){
 assert.ok(positive(id)&&positive(attempt));const root=path.resolve(controlRoot),directory=path.join(root,'infra','reviewed-deployment-refusals'),file=path.join(directory,`${id}-${attempt}.json`);
 if(!existsSync(file))return null;
 assert.equal(realpathSync(directory),directory);assert.equal(realpathSync(file),file);const stat=lstatSync(file);assert.ok(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>0&&stat.size<=65536);
 const proof=validateReviewedDeploymentRefusal(JSON.parse(readFileSync(file,'utf8')));assert.equal(proof.repository,repository);assert.equal(proof.failed.id,id);assert.equal(proof.failed.attempt,attempt);return proof;
}
export function assertReviewedRefusalRun(proof,{identity,job,now}){
 validateReviewedDeploymentRefusal(proof);assert.ok(Date.parse(proof.observedAt)<=now);
 assert.equal(identity.id,proof.failed.id);assert.equal(identity.runAttempt,proof.failed.attempt);assert.equal(identity.controlCommit,proof.failed.controlCommit);assert.equal(identity.repository,proof.repository);assert.equal(identity.event,proof.failed.event??'workflow_dispatch');assert.equal(identity.conclusion,'failure');assert.equal(job.conclusion,'failure');assert.equal(job.completed_at,proof.failed.completedAt);
 if(isCaptureOnlyRefusal(proof)){const start=Date.parse(job.started_at);assert.ok(Number.isFinite(start)&&start<=Date.parse(proof.captureOnly.capturedAt));}
 return proof;
}
export function assertReviewedRefusalBaseline(proof,run,manifest){
 validateReviewedDeploymentRefusal(proof);assert.equal(run.id,proof.baseline.id);assert.equal(run.runAttempt,proof.baseline.attempt);assert.equal(run.controlCommit,proof.baseline.controlCommit);
 if(manifest){assert.equal(manifest.releaseId,proof.baseline.releaseId);assert.equal(evidenceHash(manifest),proof.baseline.manifestHash);}return proof;
}
