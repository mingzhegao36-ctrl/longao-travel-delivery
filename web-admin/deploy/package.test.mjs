import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, readdir, rm } from 'node:fs/promises';
import { join, resolve, relative, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { validateBuildInput, verifyBuildCopy } from './build-input.mjs';
import { createGateway } from './gateway.mjs';

const exec = promisify(execFile);
const html = '<link rel="stylesheet" href="/assets/main.css"><script type="module" src="/assets/main.js"></script>';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'longao-package-'));
  t.after(async () => {
    // Delete only the exact temporary directory created by this test.
    assert.equal(relative(resolve(tmpdir()), root), basename(root));
    assert.ok(basename(root).startsWith('longao-package-'));
    await rm(root, { recursive: true, force: true });
  });
  for (const dir of ['deploy', 'dist/assets', '.local/longao-connected-web', 'api/apps/api/src', 'api/apps/miniprogram']) {
    await mkdir(join(root, dir), { recursive: true });
  }
  for (const name of ['package.mjs', 'build-input.mjs', 'start.mjs', 'gateway.mjs', 'Dockerfile', 'README.md']) {
    await copyFile(new URL(name, import.meta.url), join(root, 'deploy', name));
  }
  for (const name of ['package.json', 'package-lock.json', 'apps/api/package.json', 'apps/api/tsconfig.json', 'apps/miniprogram/package.json']) {
    await writeFile(join(root, 'api', name), '{}');
  }
  await writeFile(join(root, 'api/.npmrc'), 'audit=false');
  await writeFile(join(root, 'api/apps/api/src/main.ts'), '// isolated packaging fixture');
  await writeFile(join(root, 'dist/index.html'), html);
  await writeFile(join(root, 'dist/assets/main.js'), 'export const marker="CURRENT_DIST";');
  await writeFile(join(root, 'dist/assets/main.css'), 'body{color:black}');
  await writeFile(join(root, 'dist/assets/lazy.js'), 'export const lazy=true;');
  await writeFile(join(root, 'dist/logo.svg'), '<svg/>');
  await writeFile(join(root, '.local/longao-connected-web/index.html'), 'OBSOLETE_CONNECTED_WEB');
  await writeFile(join(root, '.local/cloud-upload.json'), 'ORIGINAL_RECEIPT');
  return root;
}

function packageCommand(root) {
  return exec(process.execPath, [join(root, 'deploy/package.mjs'), join(root, 'api')], {
    cwd: tmpdir(), windowsHide: true, timeout: 15000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir() },
  });
}

test('preflight failures preserve original receipt and create no packaging stage', async t => {
  for (const mode of ['missing-dist', 'missing-index', 'empty-index', 'blank-index', 'missing-js', 'missing-css']) {
    await t.test(mode, async t => {
      const root = await fixture(t);
      if (mode === 'missing-dist') {
        const target = resolve(root, 'dist');
        assert.equal(relative(root, target), 'dist');
        await rm(target, { recursive: true });
      } else if (mode === 'missing-index') await rm(join(root, 'dist/index.html'));
      else if (mode === 'empty-index') await writeFile(join(root, 'dist/index.html'), '');
      else if (mode === 'blank-index') await writeFile(join(root, 'dist/index.html'), ' \n ');
      else await rm(join(root, mode === 'missing-js' ? 'dist/assets/main.js' : 'dist/assets/main.css'));
      await assert.rejects(packageCommand(root), /Run npm run build/);
      assert.equal(await readFile(join(root, '.local/cloud-upload.json'), 'utf8'), 'ORIGINAL_RECEIPT');
      assert.deepEqual((await readdir(join(root, '.local'))).sort(), ['cloud-upload.json', 'longao-connected-web']);
    });
  }
});

test('preflight rejects traversal, encoded traversal and external application entries', async t => {
  const root = await fixture(t);
  for (const src of ['../outside.js', '/assets/../../outside.js', '/%2e%2e/outside.js',
    '/assets%2f..%2f..%2foutside.js', '..\\outside.js', 'C:/outside.js',
    'https://example.invalid/app.js', '//example.invalid/app.js', 'data:text/javascript,alert(1)', '%ZZ']) {
    await writeFile(join(root, 'dist/index.html'), `<script type="module" src="${src}"></script>`);
    await assert.rejects(validateBuildInput(root), /Invalid dist build input/);
  }
  await writeFile(join(root, 'dist/index.html'), '<script type="module">alert(1)</script>');
  await assert.rejects(validateBuildInput(root), /local module script/);
});

test('copied build includes lazy chunks and public files; stale or missing copies fail verification', async t => {
  const root = await fixture(t);
  const build = await validateBuildInput(root);
  assert.deepEqual(Object.keys(build.files).sort(), ['assets/lazy.js', 'assets/main.css', 'assets/main.js', 'index.html', 'logo.svg']);
  await verifyBuildCopy(build, join(root, 'dist'));
  await writeFile(join(root, 'dist/assets/lazy.js'), 'changed-after-validation');
  await assert.rejects(verifyBuildCopy(build, join(root, 'dist')), /differs/);
});

test('package and gateway use dist from any cwd and never the obsolete connected-web directory', async t => {
  const root = await fixture(t);
  const result = await packageCommand(root);
  const receipt = JSON.parse(await readFile(join(root, '.local/cloud-upload.json'), 'utf8'));
  assert.match(result.stdout, /cloud-upload-.*\.zip/);
  const build = await validateBuildInput(root);
  await verifyBuildCopy(build, join(receipt.stage, 'public-web'));
  const listing = await exec('tar.exe', ['-tf', receipt.zip], { windowsHide: true });
  assert.match(listing.stdout, /public-web\/assets\/lazy\.js/);
  assert.doesNotMatch(listing.stdout, /longao-connected-web|node_modules|swift-backend/);
  for (const name of Object.keys(build.files)) {
    const extracted = await exec('tar.exe', ['-xOf', receipt.zip, './public-web/' + name], {
      windowsHide: true, encoding: 'buffer', maxBuffer: 1024 * 1024,
    });
    assert.deepEqual(extracted.stdout, await readFile(join(root, 'dist', name)));
  }
  const server = createServer(createGatewayListener(build.directory));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/admin/refunds');
    assert.equal(await response.text(), html);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

function createGatewayListener(root) {
  // Gateway creates its own http.Server; reuse its request listener without starting an API.
  return createGateway({ root, longaoPort: 1 }).listeners('request')[0];
}
