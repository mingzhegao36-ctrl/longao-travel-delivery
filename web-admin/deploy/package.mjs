import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { validateBuildInput, verifyBuildCopy } from './build-input.mjs';

const swift = fileURLToPath(new URL('../', import.meta.url));
const longao = resolve(process.argv[2] || '');
if (!process.argv[2]) throw new Error('Provide the Longao source directory');
const build = await validateBuildInput(swift);
await mkdir(resolve(swift, '.local'), { recursive: true });
const stage = await mkdtemp(resolve(swift, '.local/cloud-upload-'));
async function copy(from, to) {
  await mkdir(dirname(to), { recursive: true });
  await cp(from, to, { recursive: true });
}
for (const file of ['package.json', 'package-lock.json', '.npmrc',
  'apps/api/package.json', 'apps/api/tsconfig.json', 'apps/api/src',
  'apps/miniprogram/package.json']) {
  await copy(resolve(longao, file), resolve(stage, file));
}
await copy(build.directory, resolve(stage, 'public-web'));
await verifyBuildCopy(build, resolve(stage, 'public-web'));
for (const file of ['start.mjs', 'gateway.mjs']) {
  await copy(resolve(swift, 'deploy', file), resolve(stage, 'deploy', file));
}
await copy(resolve(swift, 'deploy/Dockerfile'), resolve(stage, 'Dockerfile'));
await copy(resolve(swift, 'deploy/README.md'), resolve(stage, '上传说明.md'));

await writeFile(resolve(stage, '.dockerignore'), '**/node_modules\n**/.env*\n**/.local\n**/*.log\n');
const zip = stage + '.zip';
const result = spawnSync('tar.exe', ['-a', '-cf', zip, '-C', stage, '.'], { stdio: 'inherit', windowsHide: true });
if (result.status !== 0) throw new Error('Packaging failed');
await writeFile(resolve(swift, '.local/cloud-upload.json'), JSON.stringify({ stage, zip }, null, 2));
console.log(zip);

