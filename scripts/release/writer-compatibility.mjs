import {assertWriterCompatibility,writerCompatibilityRequirements,evidenceHash,compositionFingerprint,writerPolicy} from './validate-manifest.mjs';
import {writerTraceBinding,validateWriterTrace} from './writer-traces.mjs';
import {assertRuntimeWriterPolicy} from './writer-environment.mjs';
import {assertRetainedWriterHistory} from './writer-retained-history.mjs';
import {writerPublication} from './writer-browser-consumption.mjs';
import {retirementWriterBaseline} from './candidate-rehearsal.mjs';
import {markWriterFailure,safeWriterFailure} from './writer-failure-diagnostics.mjs';

async function writerStep(phase, action) {
  try { return await action(); }
  catch (error) { throw markWriterFailure(error, {phase}); }
}

/** Collect executable traces, never accept an arbitrary external receipt file.
 * All required drivers are checked BEFORE any probe. Absent drivers refuse the
 * stage; consumers cannot substitute an eight-stage OFF report for ON.
 */
export async function collectWriterCompatibility(input,io,{runId}) {
  const before=await writerStep('candidate-observation',async()=>{const value=await io.observeCandidate();assertRuntimeWriterPolicy(value.environment,{manifest:input.manifest});return value;});
  const previous=input.previousManifest?await writerStep('previous-observation',async()=>{const value=await io.observePrevious();assertRuntimeWriterPolicy(value.environment,input.active);return value;}):null;
  const check={id:'writer-compatibility',status:'passed',compositionFingerprint:compositionFingerprint(input.manifest),writerPolicy:writerPolicy(input.manifest),
    candidate:{images:before.images,identities:before.identities},previous:previous?{state:input.active,images:previous.images,identities:previous.identities}:null,
    executionProfile:{candidate:before.executionProfile,previous:previous?.executionProfile??null},outcomes:[],traces:[]};
  const receipt={runId,activeHash:input.activeHash,backupHash:input.backupHash},binding=writerTraceBinding(input.manifest,check,receipt);
  const bundle={previousManifest:input.previousManifest,images:before.images,identities:before.identities,rehearsalReceipt:receipt,...retirementWriterBaseline(input)};
  const required=writerCompatibilityRequirements(input.manifest,bundle,check);
  if(required.includes('frontend-pending-job-reload'))check.writerPublication=writerPublication(input.publishedCandidate,input.verifiedReleaseRun);
  for(const id of required)if(typeof io.drivers?.[id]!=='function')throw Object.assign(Error('Executable writer outcome adapter is not implemented'),{code:'WRITER_PROBE_UNAVAILABLE',outcomeId:id});
  if(required.length&&typeof io.retainedHistory!=='function')throw Object.assign(Error('Actual full-history restore adapter is not implemented'),{code:'WRITER_HISTORY_UNAVAILABLE'});
  // Validate exact observed identities/readers BEFORE executing a format probe.
  // The final validator below checks all observations/traces again. This guard
  // cannot use fabricated outcome hashes to authorize a bundle.
  await writerStep('ownership',()=>io.assertOwnedImages(binding));
  let failure,historyFailed=false;
  async function history(){
    try{check.retainedHistory=assertRetainedWriterHistory(await io.retainedHistory(),input.backupHash);}
    catch(error){historyFailed=true;throw markWriterFailure(error,{phase:'retained-history'});}
  }
  async function publicFixtures(){
    for(const id of required){
      if(historyFailed)return; // The in-flight fixture has already run its own cleanup.
      try{
        const trace=await io.drivers[id](binding);
        validateWriterTrace(trace,id,binding);
        check.traces.push(trace);check.outcomes.push({id,status:'passed',traceHash:evidenceHash(trace)});
      }catch(error){throw markWriterFailure(error,{phase:'outcome',outcome:id});}
    }
  }
  try{
    if(required.length&&io.isolatedPublicFixtures===true){
      // Only the hosted adapter owns disjoint databases, networks and volumes.
      // Never restore the candidate or start teardown while either runner is active.
      const [retained,fixtures]=await Promise.allSettled([history(),publicFixtures()]);
      if(retained.status==='rejected'){
        const detail=fixtures.status==='rejected'?safeWriterFailure(fixtures.reason):null;
        if(detail?.cleanupFailed||detail?.phase==='probe-cleanup')
          markWriterFailure(retained.reason,{cleanupFailed:true});
        throw retained.reason;
      }
      if(fixtures.status==='rejected')throw fixtures.reason;
    }else if(required.length){
      await history();
      await publicFixtures();
    }
  }catch(error){failure=error;}
  finally{
    try{
      await writerStep('candidate-restore',async()=>{
        const after=await io.restoreCandidateAndObserve();
        assertRuntimeWriterPolicy(after.environment,{manifest:input.manifest});
        if(evidenceHash({images:after.images,identities:after.identities})!==evidenceHash(check.candidate))throw Error('Writer probe failed to restore exact candidate');
        if(evidenceHash(after.executionProfile)!==evidenceHash(check.executionProfile.candidate))throw Error('Writer probe failed to restore candidate runtime profile');
      });
    }catch(error){if(failure)markWriterFailure(failure,{candidateRestoreFailed:true});else failure=error;}
  }
  if(failure)throw failure;
  await writerStep('final-validation',()=>assertWriterCompatibility(input.manifest,bundle,check));
  return check;
}
