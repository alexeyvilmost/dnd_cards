import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publicRelease} from './status.mjs';

const frontend={component:'frontend',identitySchemaVersion:1,provenance:'baked',releaseId:'candidate-1',
  releaseCommit:'1'.repeat(40),sourceCommit:'2'.repeat(40),inputFingerprint:'sha256:'+'3'.repeat(64)};
const backend={...frontend,component:'backend',sourceCommit:'4'.repeat(40),status:'ok'};
test('release status permits reuse of older components within one release',()=>{
  const result=publicRelease(frontend,backend);
  assert.equal(result.components.backend.sourceCommit,backend.sourceCommit);
  assert.equal(result.releaseCommit,frontend.releaseCommit);
  assert.equal(result.manifestChecked,false);
});
test('release status rejects mixed deployments and unhealthy or unverified identities',()=>{
  for(const delta of [{releaseCommit:'5'.repeat(40)},{releaseId:'other'},{status:'down'},
    {source_commit:'6'.repeat(40)},{component:'frontend'},{provenance:'unverified'},{inputFingerprint:null}]) {
    assert.throws(()=>publicRelease(frontend,{...backend,...delta}));
  }
  assert.throws(()=>publicRelease(frontend,backend,{}));
});
