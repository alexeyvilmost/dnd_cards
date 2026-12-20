import test from 'node:test';
import assert from 'node:assert/strict';
import {assertDeployment} from '../scripts/publish.mjs';

const sha='a'.repeat(40);
const info={deployment:'123',run:'456',attempt:'1',sha};
function runs() {
  const repository={full_name:'alexeyvilmost/dnd_cards'};
  const common={repository,head_repository:repository,head_branch:'main',head_sha:sha,run_attempt:1};
  return {
    'commits/main':{sha},
    'actions/runs/123':{...common,id:123,path:'.github/workflows/deploy.yml',status:'completed',conclusion:'success'},
    'actions/runs/456':{...common,id:456,path:'.github/workflows/campaigns.yml',status:'in_progress',event:'workflow_dispatch'},
  };
}
test('campaigns must match the verified main release and the current protected workflow',async()=>{
  const ready=runs();
  assert.equal(await assertDeployment(info,key=>ready[key]),1);
  for(const [key,patch] of [
    ['commits/main',{sha:'d'.repeat(40)}],
    ['actions/runs/123',{status:'in_progress'}], ['actions/runs/123',{conclusion:'failure'}],
    ['actions/runs/123',{head_sha:'b'.repeat(40)}], ['actions/runs/123',{head_repository:{full_name:'fork/repo'}}],
    ['actions/runs/456',{event:'pull_request'}], ['actions/runs/456',{run_attempt:2}],
    ['actions/runs/456',{path:'.github/workflows/deploy.yml'}],
  ]) {
    const current=runs();
    Object.assign(current[key],patch);
    await assert.rejects(assertDeployment(info,route=>current[route]));
  }
  await assert.rejects(assertDeployment({...info,deployment:'../bad'},()=>assert.fail('remote I/O')));
});
