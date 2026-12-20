import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const [target,commit] = process.argv.slice(2);
async function probe(url,enable) {
  const request = route=>fetch(url+'/campaigns-api/'+route,{signal:AbortSignal.timeout(6000),redirect:'error',cache:'no-store'});
  const response=await request('health');
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.service,'campaigns');
  assert.equal(result.status,'ok');
  assert.equal(result.schema,3);
  assert.equal(result.database,'ok');
  assert.equal(result.enabled,enable);
  assert.equal((await request('campaigns')).status,401);
}
if (target==='public') {
  // Allow the private resolver's negative lookup to expire after first launch.
  for(let n=0;;n++) {
    try { await probe('https://bagofholding.ru',true); break; }
    catch (error) {if(n===6)throw error; await sleep(2500);}
  }
} else {
  assert.match(commit,/^[0-9a-f]{40}$/);
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:45000}).trim();
  assert.equal(docker('image','inspect','--format','{{index .Config.Labels "org.opencontainers.image.revision"}}',target),commit);
  const name='campaign-test-'+randomUUID();
  const id=docker('run','--name',name,'--network','none','--read-only','--tmpfs','/data:uid=1000,gid=1000,mode=0700',
    '--tmpfs','/tmp:mode=1777','--cap-drop','ALL','--security-opt','no-new-privileges','--detach',target);
  assert.match(id,/^[a-f0-9]{64}$/);
  try {
    for(let i=0;;i++) {
      if(docker('exec',id,'node','-p',"require('fs').existsSync('/data/campaigns.sqlite')")==='true') break;
      assert(i<18); await sleep(500);
    }
    docker('exec',id,'node','--input-type=module','-e',
      "import assert from 'node:assert/strict';await ("+probe.toString()+")('http://127.0.0.1:8090',false)");
    docker('exec',id,'node','--check','/app/backup.mjs');
  } finally { docker('rm','-f',id); }
}
console.log('Campaign health, database and anonymous denial passed.');
