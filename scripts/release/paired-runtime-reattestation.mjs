// Single reviewed predecessor transition, not a Docker normalization policy.
// Its *cause* is unknown. The immutable October anchor attests only the old
// runtime. The December profile must pass an independent private launch audit
// AND match the entire new pair exactly. No historical backup is opened here.
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {deploymentEnvironment} from './deploy-state.mjs';
import {readRetainedRuntime} from './retained-runtime.mjs';
import {assertProtectedPath} from './ui-host-observation.mjs';
import {assertImmutablePreservation} from './ui-preservation.mjs';
import {verifyOriginalFullAnchor} from './ui-release-receipt.mjs';
import {evidenceHash} from './validate-manifest.mjs';
import {validateReviewedDeploymentRefusal} from './reviewed-deployment-refusal.mjs';

export const pairedReleaseId='candidate-6f192fe1f4ae-1e423693686d';
const anchorHash='sha256:320321e215bd270952140ef169edbd3324edd768aceb57d1a43ab088d71b6254';
const operationHash='sha256:95831f0cd0a8d4cc59cef6f99474db7fd3a747d23a1987e6a965c06131266b39';
const compositionSHA='sha256:267c50efe7b863e4d098c194226f57b110e41fa494e237439a3e753d0d99c0c7';
const pastProof='sha256:b7598ca9aa88dec10c09e398bb090b47a9c1019580b77de214f3a68293d4bc1f';
const liveProof='sha256:6f52950d31231a32e052a11ec43e233d70d789cf2659717cc62750140bed13b3';
const same=(a,b)=>a!==undefined&&b!==undefined&&evidenceHash(a)===evidenceHash(b);
const sha=b=>'sha256:'+createHash('sha256').update(b).digest('hex');
const services={backend:'backend',rulesWorker:'rules-worker'};
function requireMatch(ok){
  if(!ok)throw Error('Paired runtime attestation refused');
}

export function exactRefusalPair(proofs,request,candidate){
  requireMatch(request.mode==='apply'&&request.repository==='alexeyvilmost/dnd_cards'
    &&candidate.manifest.previousReleaseId===pairedReleaseId&&!candidate.frontendVerification
    &&!candidate.provenance?.firstAdoptionRecovery&&proofs.length===2);
  const [past,live]=[...proofs].sort((a,b)=>a.failed.id-b.failed.id);
  for(const p of [past,live])validateReviewedDeploymentRefusal(p);
  requireMatch(evidenceHash(past)===pastProof&&evidenceHash(live)===liveProof);
  for(const key of ['baseline','hostConfigHash','retained','operations','services','databaseBindingHash','routingSecurityHash'])
    requireMatch(same(past[key],live[key]));
  requireMatch(past.baseline.releaseId===pairedReleaseId&&past.baseline.id===38707390820&&past.baseline.attempt===1
    &&Date.parse(past.observedAt)<Date.parse(live.captureOnly.capturedAt)
    &&Date.parse(live.failed.completedAt)<Date.parse(live.observedAt));
  for(const key of Object.keys(services)){
    const {configurationHash:before,...original}=past.protectedRuntime[key];
    const {configurationHash:after,...current}=live.protectedRuntime[key];
    requireMatch(before!==after&&same(original,current));
  }
  return {past,live};
}

// Never accept a component-wise mix of old/new hashes; the historical and
// current *whole* observations must match their respective pinned proofs.
export function checkRuntimeEpochs(pair,historical,current){
  for(const [proof,observation] of [[pair.past,historical],[pair.live,current]]){
    requireMatch(observation.activeHash===proof.baseline.activeHash
      &&observation.kind==='ui-host-observation'
      &&Date.parse(observation.observedAt)>0);
    for(const key of ['services','protectedRuntime','databaseBindingHash','routingSecurityHash'])
      requireMatch(same(observation[key],proof[key]));
  }
  requireMatch(current.scope==='whole-application'&&Date.parse(historical.observedAt)<Date.parse(pair.past.observedAt)
    &&Date.parse(current.observedAt)>=Date.parse(pair.live.observedAt)
    &&same(historical.executionProfile,current.executionProfile)
    &&same(historical.certifications,current.certifications));
  assertImmutablePreservation(historical.files,current.files);
}

function privateBytes(root,file){
  const read=()=>lstatSync(assertProtectedPath(root,file));
  const before=read();
  requireMatch(process.platform==='linux'&&before.uid===0&&before.gid===0&&before.nlink===1
    &&(before.mode&0o7777)===0o600&&before.size<=32*1024*1024);
  const data=readFileSync(file),after=read();
  for(const k of ['dev','ino','uid','gid','mode','nlink','size','mtimeMs','ctimeMs'])requireMatch(before[k]===after[k]);
  requireMatch(data.length===before.size);
  return data;
}

function readHistory(root,active,pair){
  const anchorFile=path.join(root,'full-anchors',anchorHash.slice(7)+'.json');
  const operationFile=path.join(root,'operations',pairedReleaseId+'.json');
  const runtimeFile=path.join(root,'releases',pairedReleaseId,'compose.runtime.json');
  const anchorBytes=privateBytes(root,anchorFile),operationBytes=privateBytes(root,operationFile);
  const doc=JSON.parse(anchorBytes),operation=JSON.parse(operationBytes);
  requireMatch(evidenceHash(doc)===anchorHash&&doc.schemaVersion===1&&doc.kind==='protected-full-ui-anchor'
    &&doc.status==='captured-after-success'&&doc.currentDatabaseSnapshot===false
    &&doc.currentDatabaseReferenceCoverage==='not_asserted'&&doc.databaseReferenceInventory==='not_executed'
    &&doc.activeHash===pair.past.baseline.activeHash&&evidenceHash(active)===doc.activeHash
    &&same(doc.anchor.manifest,active.manifest)&&evidenceHash(active.manifest)===pair.past.baseline.manifestHash
    &&doc.operationHash===operationHash&&evidenceHash(operation)===operationHash
    &&operation.status==='succeeded'&&same(operation.plan.desired,active)
    &&doc.runtimeDocument.file===runtimeFile&&doc.runtimeDocument.sha256===compositionSHA
    &&sha(privateBytes(root,runtimeFile))===compositionSHA
    &&doc.observedAt===doc.observation.observedAt&&same(doc.executionProfile,doc.observation.executionProfile));
  const domain=doc.anchor.domain,old=pair.past.protectedRuntime;
  requireMatch(same(verifyOriginalFullAnchor(doc.anchor,{domain,recovery:doc.recovery}),doc.binding)
    &&domain.backendConfigurationHash===old.backend.configurationHash&&domain.workerConfigurationHash===old.rulesWorker.configurationHash
    &&domain.backendMountsHash===old.backend.mountsHash&&domain.workerMountsHash===old.rulesWorker.mountsHash
    &&domain.databaseBindingHash===pair.past.databaseBindingHash&&domain.routingSecurityHash===pair.past.routingSecurityHash
    &&same(doc.anchor.files,doc.observation.files));
  return {historical:doc.observation,anchorSHA:sha(anchorBytes),operationSHA:sha(operationBytes)};
}

function environment(rows){
  const values=new Map();
  for(const row of rows){
    const i=row.indexOf('='),name=row.slice(0,i);
    requireMatch(i>0&&!values.has(name));
    values.set(name,row.slice(i+1));
  }
  return values;
}

// Full image defaults + private resolved Compose environment, not just public
// flags or label hashes. Never log the projected document or assertion values.
export function checkProtectedLaunch(key,service,container,image,runtime){
  const cfg=container.Config,host=container.HostConfig;
  requireMatch(Object.hasOwn(services,key)&&container.Id===runtime.containerId
    &&container.Image===image.Id&&cfg.Image===service.image&&image.RepoDigests.includes(service.image)
    &&cfg.User===(key==='backend'?'app':'node')&&host.Privileged===false&&host.ReadonlyRootfs===true
    &&same(host.SecurityOpt,['no-new-privileges:true'])&&host.RestartPolicy.Name==='unless-stopped'
    &&host.PublishAllPorts===false&&Object.keys(host.PortBindings??{}).length===0
    &&host.NetworkMode==='bagofholding_edge'&&same(Object.keys(container.NetworkSettings.Networks),['bagofholding_edge']));
  for(const k of ['CapAdd','CapDrop','Devices','DeviceRequests'])requireMatch(host[k]===null||same(host[k],[]));
  // The actual backend image omits Cmd while its container reports null.
  // This is NOT a normalization of configurationHash: the exact raw value
  // remains covered below. No explicit Compose override or empty [] allowed.
  requireMatch(service.command==null&&service.entrypoint==null
    &&Array.isArray(image.Config.Entrypoint)&&image.Config.Entrypoint.length===1
    &&same(cfg.Entrypoint,image.Config.Entrypoint));
  if(key==='backend')requireMatch(!Object.hasOwn(image.Config,'Cmd')&&cfg.Cmd===null);
  else requireMatch(Array.isArray(image.Config.Cmd)&&image.Config.Cmd.length===2&&same(cfg.Cmd,image.Config.Cmd));
  requireMatch(Array.isArray(container.Args)
    &&same([container.Path,...container.Args],[...image.Config.Entrypoint,...(image.Config.Cmd??[])]));
  const expected=environment(image.Config.Env??[]),actual=environment(cfg.Env);
  for(const [k,v] of Object.entries(service.environment)){
    requireMatch(typeof v==='string');
    expected.set(k,v.replaceAll('$$','$'));
  }
  requireMatch(actual.size===expected.size);
  for(const [k,v] of expected)requireMatch(actual.get(k)===v);
  requireMatch(evidenceHash({Config:{...cfg,Env:[...cfg.Env].sort()},HostConfig:host})===runtime.configurationHash);
}

export function inspectEpoch({config,active,pair,actual,command}){
  try{
    const history=readHistory(config.root,active,pair);
    checkRuntimeEpochs(pair,history.historical,actual);
    const retained=readRetainedRuntime(config,active,{command,expectedEnvironment:deploymentEnvironment(active)});
    requireMatch(retained.databaseHash===actual.databaseBindingHash);
    retained.assertLive();
    const document=retained.document();
    for(const [key,name] of Object.entries(services)){
      const runtime=actual.protectedRuntime[key];
      const inspect=args=>{
        const rows=JSON.parse(command(args));
        requireMatch(Array.isArray(rows)&&rows.length===1);
        return rows[0];
      };
      checkProtectedLaunch(key,document.services[name],inspect(['inspect',runtime.containerId]),
        inspect(['image','inspect',actual.services[key].imageDigest]),runtime);
    }
    retained.assertUnchanged();
    return history;
  }catch{throw Error('Protected launch or historical runtime evidence not verified');}
}

export function requireStableEpoch(before,after,start,end){
  const stable=({observedAt,files,...rest})=>({...rest,files:{...files,observedAt:null}});
  requireMatch(Date.parse(after.observedAt)>=Date.parse(before.observedAt)
    &&same(stable(before),stable(after))&&same(start,end));
  return {status:'verified-paired-runtime-observations',anchorHash,operationHash,pastProof,liveProof,
    historicalCause:'unknown',currentDatabaseSnapshot:false};
}
