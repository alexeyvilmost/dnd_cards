import {execFileSync} from 'node:child_process';
import {lstatSync, readFileSync, realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {cleanEnvironment, repositoryRoot, resolveTool} from './runtime.mjs';
import {verifyNodeResult} from './suites.mjs';
import {safeNodeFailureDiagnostics} from './node-failure-diagnostics.mjs';

// These files test Linux permissions and host evidence. Run the entire files
// on Linux so a skipped case is still a hard failure in either TAP report.
const linuxOnly = new Set([
  'scripts/release/first-adoption-recovery-host.test.mjs',
  'scripts/release/reviewed-deployment-refusal.test.mjs',
]);
const containerRoot = '/tmp/contracts';

async function contractArchive(files) {
  // Use the import graph only. Node runs the original, unbundled source.
  const {build} = createRequire(new URL('../../frontend/package.json', import.meta.url))('esbuild');
  const {metafile} = await build({
    absWorkingDir:repositoryRoot, entryPoints:files, platform:'node', format:'esm',
    bundle:true, metafile:true, write:false, outdir:'outputs', logLevel:'silent',
  });
  const sources = Object.keys(metafile.inputs);
  if (sources.some(file => !/^scripts\/(release|testing|database)\/[a-zA-Z0-9._-]+\.mjs$/.test(file))) {
    throw Error('Unexpected dependency in Linux contract tests');
  }
  // Fixtures read directly with fs are not part of the module graph.
  sources.push('infra/release-manifest.schema.json', 'backend/migrations/data/retire-legacy-characters-302.sql');
  if (files.includes('scripts/release/reviewed-deployment-refusal.test.mjs')) {
    sources.push('scripts/release/candidate-rehearsal.mjs', 'scripts/release/backup-manifest.mjs');
    for (const id of ['37405297914','37414694346','37420370284','37428679118','37481467119','50786083623','50806393295']) {
      sources.push(`infra/reviewed-deployment-refusals/${id}-1.json`);
    }
  }
  for (const file of sources) {
    const absolute = path.join(repositoryRoot, file);
    if (!lstatSync(absolute).isFile() || realpathSync(absolute) !== absolute) throw Error(`Invalid contract input: ${file}`);
  }
  return execFileSync(resolveTool('tar'), ['-cf','-',...new Set(sources)], {
    cwd:repositoryRoot, env:cleanEnvironment(), windowsHide:true, maxBuffer:16*1024*1024,
  });
}

export async function runWindowsContracts(files, {invoke, runNative}) {
  const selected = files.filter(file => linuxOnly.has(file));
  if (!selected.length) return runNative(files);
  const {baseImages:{NODE_IMAGE:image}} = JSON.parse(readFileSync(new URL('../../infra/release-build-config.json', import.meta.url),'utf8'));
  if (!/^node@sha256:[a-f0-9]{64}$/.test(image)) throw Error('Expected a pinned Node image for Linux contracts');
  const input = await contractArchive(selected);
  // A local daemon only, no inherited Docker context, credentials or bind mounts.
  const argv = [
    '--host=npipe:////./pipe/docker_engine', '--config', path.join(repositoryRoot,'outputs','testing',randomUUID()),
    'run','--rm','-i','--network=none','--read-only','--user=node','--cap-drop=ALL','--security-opt=no-new-privileges',
    '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=128m',image,'sh','-ec',
    `mkdir ${containerRoot} && cd ${containerRoot} && tar -xf - && exec node --test --test-reporter=tap "$@"`,
    'contracts',...selected,
  ];
  let linux;
  try {
    linux = verifyNodeResult(await invoke('node-contracts-linux',resolveTool('docker'),argv,{input,timeout:900_000}));
  } catch (error) {
    error.nodeDiagnostics = safeNodeFailureDiagnostics(error.output,{files:selected,root:containerRoot});
    error.message = `Linux contracts require Docker Desktop in Linux container mode. ${error.message}`;
    throw error;
  }
  const rest = files.filter(file => !linuxOnly.has(file));
  const native = rest.length ? await runNative(rest) : {tests:0,passed:0,skipped:0};
  return {
    tests:native.tests+linux.tests, passed:native.passed+linux.passed, skipped:native.skipped+linux.skipped,
    linux:{...linux, files:selected, image},
  };
}
