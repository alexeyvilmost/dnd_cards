// Bind the independent campaigns deployment to the *already deployed* main
// workflow. This file is also run from its verified control archive on the VPS.
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute, sshArguments, shellQuote } from '../../scripts/release/ssh-transport.mjs';
import { rollout } from './rollout.mjs';

const repository = 'alexeyvilmost/dnd_cards';
const workflow = '.github/workflows/campaigns.yml';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const check = (ok, message) => { if (!ok) throw Error(message); };
const positive = value => /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));
const imageBase = 'ghcr.io/' + repository + '/campaigns';
const file = fileURLToPath(import.meta.url);
const root = resolve(file, '../../..');

export async function assertDeployment(info, get) {
  const {sha, deployment, run, attempt} = info;
  check(/^[a-f0-9]{40}$/.test(sha) && [deployment,run,attempt].every(positive), 'Invalid release identifiers');
  const [main, deployed, current] = await Promise.all(['commits/main', 'actions/runs/'+deployment, 'actions/runs/'+run].map(get));
  check(main.sha === sha, 'main has advanced');
  for (const job of [deployed,current]) {
    check(job.repository.full_name === repository && job.head_repository.full_name === repository &&
      job.head_branch === 'main' && job.head_sha === sha, 'Repository or commit mismatch');
  }
  check(deployed.path === '.github/workflows/deploy.yml' && deployed.conclusion === 'success' &&
    deployed.status === 'completed' && String(deployed.id) === deployment && positive(deployed.run_attempt),
    'Successful main deployment required');
  check(current.path === workflow && current.status === 'in_progress' && current.event === 'workflow_dispatch' &&
    String(current.id) === run && String(current.run_attempt) === attempt, 'Unexpected campaigns workflow');
  return deployed.run_attempt;
}

function github(info, token) {
  check(token && !/\s/.test(token), 'Missing read token');
  return assertDeployment(info, async route => {
    const response = await fetch('https://api.github.com/repos/'+repository+'/'+route, {
      headers: { Authorization: 'Bearer '+token, Accept: 'application/vnd.github+json' },
      redirect:'error', signal:AbortSignal.timeout(18000),
    });
    check(response.ok, 'Cannot verify deployment with GitHub');
    return response.json();
  });
}

function policy() {
  check(read(join(root,'infra/deployment-policy.json')).productionEnabled === true &&
    read(join(root,'infra/release-build-config.json')).enabled === true, 'Production disabled');
}

function image(info) {
  check(/^sha256:[a-f0-9]{64}$/.test(info.digest) && /^[\w-]+(?:\[bot\])?$/.test(info.actor), 'Invalid image or actor');
  return imageBase+'@'+info.digest;
}

async function host() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const {info, token} = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const deployAttempt = await github(info,token);
  const attempt = '/opt/bagofholding/deploy-attempts/deploy-'+info.deployment+'-'+deployAttempt;
  check(realpathSync(root) === attempt+'/control', 'Expected the original main control checkout');
  policy();
  const proof = read(attempt+'/deployed-release/deployment.json');
  const main = read('/opt/bagofholding/active.json');
  check(proof.status === 'succeeded' && proof.releaseCommit === info.sha && proof.controlCommit === info.sha &&
    main.status === 'active' && main.manifest.releaseId === proof.releaseId && main.manifest.releaseCommit === info.sha,
    'Live release differs from protected deployment receipt');
  const ref = image(info);
  const config = mkdtempSync(join(tmpdir(),'boh-pull-'));
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_CONFIG: config };
  try {
    await execute('docker',['login','ghcr.io','--username',info.actor,'--password-stdin'],{input:token,env,timeout:60000});
    await execute('docker',['pull',ref],{env,timeout:300000});
  } finally { rmSync(config, {recursive:true,force:true}); }
  await github(info,token);
  const args = [info.sha,ref,info.run];
  await rollout(['deploy',...args]);
  const receipt = await rollout(['verify',...args]);
  // The actual receipt and all counts and file names stay on the host.
  console.log(JSON.stringify({deployment:info.run,sourceCommit:receipt.sourceCommit,imageDigest:receipt.imageDigest,
    backup:receipt.backup.sha256,restore:receipt.restoreDrill,probe:receipt.probe}));
}

async function runner(command) {
  const e=process.env;
  const info={sha:e.GITHUB_SHA,run:e.GITHUB_RUN_ID,attempt:e.GITHUB_RUN_ATTEMPT,deployment:e.MAIN_DEPLOYMENT,actor:e.GITHUB_ACTOR,digest:e.IMAGE_DIGEST};
  policy();
  check(e.GITHUB_REPOSITORY===repository && e.GITHUB_WORKFLOW_REF===repository+'/'+workflow+'@refs/heads/main'
    && e.GITHUB_EVENT_NAME==='workflow_dispatch' && e.GITHUB_REF==='refs/heads/main' && e.PRODUCTION_DEPLOY_ENABLED==='true',
    'Only protected main can publish campaigns');
  const deployAttempt=await github(info,e.GITHUB_TOKEN);
  if(command==='check') return;
  check(command==='publish','Unknown action');
  const ref=image(info);
  const endpoint={host:e.DEPLOY_SSH_HOST,user:e.DEPLOY_SSH_USER,port:Number(e.DEPLOY_SSH_PORT || 22)};
  const nodePath=e.DEPLOY_SSH_NODE;
  check(/^\/[a-zA-Z0-9_./-]+$/.test(nodePath) && !nodePath.includes('..') &&
    e.DEPLOY_SSH_PRIVATE_KEY?.includes('PRIVATE KEY') && e.DEPLOY_SSH_KNOWN_HOSTS?.trim(),'Missing deployment identity');
  const temp=mkdtempSync(join(tmpdir(),'boh-campaigns-'));
  try {
    const key=join(temp,'key'), hosts=join(temp,'known_hosts');
    writeFileSync(key,e.DEPLOY_SSH_PRIVATE_KEY.trim()+'\n',{mode:0o600});
    writeFileSync(hosts,e.DEPLOY_SSH_KNOWN_HOSTS.trim()+'\n',{mode:0o600});
    const control='/opt/bagofholding/deploy-attempts/deploy-'+info.deployment+'-'+deployAttempt+'/control';
    // Match the exact checked-in transport, deployment CLI and policy. There
    // is no code transfer here and no checkout on the production server.
    const expected=['campaigns/scripts/publish.mjs','campaigns/scripts/rollout.mjs','scripts/release/ssh-transport.mjs',
      'infra/deployment-policy.json','infra/release-build-config.json'].map(path=>sha256(readFileSync(join(root,path)))+'  '+path).join('\n');
    const remote='set -eu; cd '+shellQuote(control)+'; printf "%s\\n" '+shellQuote(expected)+' | sha256sum -c --status; exec '+shellQuote(nodePath)+' campaigns/scripts/publish.mjs host';
    const raw=await execute('ssh',sshArguments(endpoint,key,hosts,remote),{input:JSON.stringify({info,token:e.GITHUB_TOKEN}),
      env:{PATH:e.PATH,HOME:e.HOME},timeout:1200000,maxOutput:16384});
    const result=JSON.parse(raw);
    check(result.sourceCommit===info.sha && result.deployment===info.run && result.restore==='passed' && result.imageDigest===ref &&
      /^[a-f0-9]{64}$/.test(result.backup) && result.probe?.database==='ok' && result.probe.enabled===true && result.probe.anonymous===401,
      'Unexpected campaigns receipt');
    console.log(JSON.stringify(result));
  } finally { rmSync(temp,{recursive:true,force:true}); }
}

if (process.argv[1] && resolve(process.argv[1])===file) {
  try { if (process.argv[2]==='host') await host(); else await runner(process.argv[2]); }
  catch {console.error('Campaign deployment failed. Inspect the protected main receipt, service history and health.');process.exitCode=1;}
}
