#!/usr/bin/env node
// Read-only drift check. A public response is never release authorization.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {validateManifest} from './validate-manifest.mjs';
import {writerHealthIdentity} from './writer-health-identity.mjs';

const root = fileURLToPath(new URL('../../',import.meta.url));
const sha = /^[0-9a-f]{40}$/;
const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:30000,
  maxBuffer:16*1024*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'},stdio:['ignore','pipe','pipe']}).trim();

export function publicRelease(frontend,backend,manifest) {
  if (manifest) validateManifest(manifest);
  const {releaseId,releaseCommit} = frontend;
  if (!sha.test(releaseCommit) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(releaseId??'')) throw Error('Invalid public release identity');
  if (manifest && (manifest.releaseCommit!==releaseCommit || manifest.releaseId!==releaseId)) throw Error('Unexpected public release');
  const components = {};
  for (const [component,response] of Object.entries({frontend,backend})) {
    const data = writerHealthIdentity(response,component);
    if (data.component!==component || data.identitySchemaVersion!==1 || data.provenance!=='baked'
      || data.releaseCommit!==releaseCommit || data.releaseId!==releaseId || !sha.test(data.sourceCommit)
      || (data.source_commit!==undefined && data.source_commit!==data.sourceCommit)
      || !/^sha256:[a-f0-9]{64}$/.test(data.inputFingerprint)) throw Error(`Invalid or inconsistent ${component} identity`);
    const declared = manifest?.components[component];
    if (declared && (declared.sourceCommit!==data.sourceCommit || declared.inputFingerprint!==data.inputFingerprint)) {
      throw Error(`${component} differs from the release manifest`);
    }
    components[component] = {sourceCommit:data.sourceCommit,inputFingerprint:data.inputFingerprint};
  }
  return {releaseId,releaseCommit,components,manifestChecked:Boolean(manifest)};
}

async function get(resource) {
  const response = await fetch('https://bagofholding.ru'+resource,
    {redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error(`${resource} HTTP ${response.status}`);
  return response.json();
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const args=process.argv.slice(2);
    if (args.length && (args.length!==2 || args[0]!=='--manifest')) throw Error('Usage: node scripts/release/status.mjs [--manifest path]');
    const manifest=args.length ? JSON.parse(readFileSync(args[1],'utf8')) : undefined;
    const [ui,api]=await Promise.all([get('/build-info.json'),get('/api/health')]);
    const production=publicRelease(ui,api,manifest);
    const head=git('rev-parse','HEAD');
    let main;
    try {main=git('ls-remote','--exit-code','origin','refs/heads/main').split('\t')[0];}
    catch {throw Error('Cannot read origin/main. Check Git access and connectivity.');}
    if (!sha.test(main)) throw Error('Invalid remote main response');
    const dirty=Boolean(git('status','--porcelain','--untracked-files=normal'));
    const aligned=head===main && main===production.releaseCommit;
    console.log(JSON.stringify({head,main,dirty,commitsAligned:aligned,production,unchecked:['rulesWorker','database','backup','rehearsal']},null,2));
    if (!aligned) process.exitCode=2;
  } catch (error) {console.error(error.message);process.exitCode=1;}
}
