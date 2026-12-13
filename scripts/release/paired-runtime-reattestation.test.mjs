import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {evidenceHash} from './validate-manifest.mjs';
import {assertReviewedRefusalObservation} from './reviewed-deployment-refusal-host.mjs';
import {pairedReleaseId,exactRefusalPair,checkRuntimeEpochs,requireStableEpoch,checkProtectedLaunch} from './paired-runtime-reattestation.mjs';

// Real public refusal documents; no protected host inputs leave production.
// The mock observation and OCI rows below are unit contracts, not evidence.
const load=id=>JSON.parse(readFileSync(new URL('../../infra/reviewed-deployment-refusals/'+id+'-1.json',import.meta.url)));
const proofs=[load(42611259530),load(42624937941)];
const request={mode:'apply',repository:'alexeyvilmost/dnd_cards'};
const candidate={manifest:{previousReleaseId:pairedReleaseId}};
const pair=exactRefusalPair(proofs,request,candidate);

test('only the exact historical pair applies, never a singleton, OR-list or UI/adoption release',()=>{
  assert.equal(exactRefusalPair([...proofs].reverse(),request,candidate).past,proofs[0]);
  for(const rows of [[],[pair.past],[pair.live],[pair.live,pair.live],[...proofs,pair.past]])
    assert.throws(()=>exactRefusalPair(rows,request,candidate));
  for(const change of [{repository:'other/dnd_cards'},{mode:'adopt'}])
    assert.throws(()=>exactRefusalPair(proofs,{...request,...change},candidate));
  for(const change of [{manifest:{previousReleaseId:'other'}},{frontendVerification:{}},{provenance:{firstAdoptionRecovery:true}}])
    assert.throws(()=>exactRefusalPair(proofs,request,{...candidate,...change}));
  for(const mutate of [p=>p.failed.attempt++,p=>p.baseline.id++,p=>p.failed.controlCommit='a'.repeat(40),
    p=>p.protectedRuntime.backend.configurationHash='sha256:'+'1'.repeat(64),p=>p.operations.pop(),
    p=>p.retained[0].sha256='sha256:'+'a'.repeat(64),p=>p.observedAt='2026-12-13T10:00:00Z']){
    for(const i of [0,1]){
      const p=structuredClone(proofs);mutate(p[i]);assert.throws(()=>exactRefusalPair(p,request,candidate));
    }
  }
});

const observation=(proof,observedAt)=>({
  kind:'ui-host-observation',scope:'whole-application',activeHash:proof.baseline.activeHash,observedAt,
  files:{schemaVersion:1,kind:'immutable-filesystem-closure',observedAt,rootsHash:'sha256:'+'1'.repeat(64),
    databaseReferenceInventory:'not_executed',currentDatabaseReferenceCoverage:'not_asserted',
    files:[{root:'artifacts',path:'x.cjs',bytes:3,sha256:'sha256:'+'2'.repeat(64)}]},
  certifications:[],executionProfile:{schemaVersion:1},services:proof.services,protectedRuntime:proof.protectedRuntime,
  databaseBindingHash:proof.databaseBindingHash,routingSecurityHash:proof.routingSecurityHash
});
const historical=observation(pair.past,'2026-10-15T09:22:47Z');
const current=observation(pair.live,'2026-12-13T09:10:00Z');

test('strict single refusal verifier still rejects current runtime for older evidence',()=>{
  assert.throws(()=>assertReviewedRefusalObservation(pair.past,{...pair.past,...current,cleanupComplete:true}),/protectedRuntime/);
  assert.throws(()=>assertReviewedRefusalObservation(pair.live,{...pair.live,...historical,cleanupComplete:true}),/protectedRuntime/);
});

test('both intact epochs required; mixed hashes, reversed chronology, changed scope and unpreserved files close the gate',()=>{
  checkRuntimeEpochs(pair,historical,current);
  assert.throws(()=>checkRuntimeEpochs(pair,current,historical));
  for(const key of ['backend','rulesWorker']){
    for(const [target,source] of [[current,historical],[historical,current]]){
      const mutated=structuredClone(target);
      mutated.protectedRuntime[key].configurationHash=source.protectedRuntime[key].configurationHash;
      assert.throws(()=>checkRuntimeEpochs(pair,target===historical?mutated:historical,target===current?mutated:current));
    }
  }
  for(const mutate of [o=>o.activeHash='other',o=>o.services.frontend.healthy=false,
    o=>o.protectedRuntime.rulesWorker.mountsHash='other',o=>o.protectedRuntime.backend.containerId='other',
    o=>o.routingSecurityHash='other',o=>o.databaseBindingHash='other',o=>o.certifications.push({}),
    o=>o.executionProfile.schemaVersion++,o=>o.observedAt='2026-11-09T14:00:00Z',
    o=>o.scope='protected-services-only',o=>o.files.files.pop(),o=>o.files.rootsHash='sha256:'+'3'.repeat(64)]){
    const value=structuredClone(current);mutate(value);assert.throws(()=>checkRuntimeEpochs(pair,historical,value));
  }
});

test('second observation accepts advancing clock only, not intervening private evidence or runtime changes',()=>{
  const after=structuredClone(current),start={historical,anchorSHA:'digest',operationSHA:'operation'};
  after.observedAt=after.files.observedAt='2026-12-13T09:10:05Z';
  assert.equal(requireStableEpoch(current,after,start,start).historicalCause,'unknown');
  assert.throws(()=>requireStableEpoch(current,after,start,{...start,anchorSHA:'different'}));
  assert.throws(()=>requireStableEpoch(current,after,start,{...start,operationSHA:'different'}));
  assert.throws(()=>requireStableEpoch(after,current,start,start));
  after.services.backend.healthy=false;
  assert.throws(()=>requireStableEpoch(current,after,start,start));
});

function fixture(key){
  const image={Id:'image',RepoDigests:['digest'],Config:{Env:['PATH=/usr/bin','VALUE=default'],Entrypoint:['/start']}};
  if(key==='rulesWorker')image.Config.Cmd=['node','worker.js'];
  const service={image:'digest',environment:{VALUE:'a$$b',PORT:'8080'}};
  const container={Id:'container',Image:image.Id,NetworkSettings:{Networks:{bagofholding_edge:{}}},
    Path:'/start',Args:key==='backend'?[]:['node','worker.js'],
    Config:{Image:'digest',User:key==='backend'?'app':'node',Env:['PORT=8080','VALUE=a$b','PATH=/usr/bin'],
      Cmd:key==='backend'?null:['node','worker.js'],Entrypoint:['/start']},
    HostConfig:{NetworkMode:'bagofholding_edge',SecurityOpt:['no-new-privileges:true'],Privileged:false,ReadonlyRootfs:true,
      PortBindings:{},PublishAllPorts:false,RestartPolicy:{Name:'unless-stopped'},CapAdd:null,CapDrop:[],DeviceRequests:null,Devices:[]}};
  return {image,service,container};
}
function runtimeFor({Config,HostConfig}){
  return {containerId:'container',configurationHash:evidenceHash({Config:{...Config,Env:[...Config.Env].sort()},HostConfig})};
}
for(const key of ['backend','rulesWorker'])test(key+': security and complete image/Compose environment must match even if someone recomputes the hash',()=>{
  const {image,service,container}=fixture(key);
  checkProtectedLaunch(key,service,container,image,runtimeFor(container));
  checkProtectedLaunch(key,{...service,command:null,entrypoint:null},container,image,runtimeFor(container));
  for(const override of [{command:['new-command']},{command:[]},{entrypoint:['new-entrypoint']}]){
    assert.throws(()=>checkProtectedLaunch(key,{...service,...override},container,image,runtimeFor(container)));
  }
  const changedImage=structuredClone(image);changedImage.Config.Cmd=['different','arguments'];
  assert.throws(()=>checkProtectedLaunch(key,service,container,changedImage,runtimeFor(container)));
  assert.throws(()=>checkProtectedLaunch(key,service,container,image,{containerId:'container',configurationHash:'other'}));
  for(const mutate of [c=>c.Id='other',c=>c.Image='different',c=>c.Config.User='root',c=>c.Config.Cmd=['other'],
    c=>c.Config.Cmd=[],c=>c.Config.Entrypoint=['changed'],c=>c.Path='/changed',c=>c.Args.push('--extra'),
    c=>c.Config.Env.push('EXTRA=value'),c=>c.Config.Env.push('VALUE=x'),c=>c.Config.Env.pop(),
    c=>c.Config.Env[1]='VALUE=unexpected',c=>c.HostConfig.Privileged=true,c=>c.HostConfig.ReadonlyRootfs=false,
    c=>c.HostConfig.SecurityOpt=[],c=>c.HostConfig.CapAdd=['SYS_ADMIN'],c=>c.HostConfig.DeviceRequests=[{}],
    c=>c.NetworkSettings.Networks.public={},c=>c.HostConfig.NetworkMode='host',c=>c.HostConfig.RestartPolicy.Name='always',
    c=>c.HostConfig.PortBindings={'8080/tcp':[{}]},c=>c.HostConfig.PublishAllPorts=true]){
    const c=structuredClone(container);mutate(c);
    assert.throws(()=>checkProtectedLaunch(key,service,c,image,runtimeFor(c)),/Paired runtime attestation refused/);
  }
});
