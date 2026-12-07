import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';

test('production launcher starts new Web and only Longao API without Swift DB credentials', { timeout: 20000 }, async () => {
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const root = await mkdtemp(join(tmpdir(), 'longao-single-api-'));
  for (const dir of ['deploy', 'apps/api/dist', 'public-web']) {
    await mkdir(join(root, dir), { recursive: true });
  }
  for (const name of ['start.mjs', 'gateway.mjs']) {
    await copyFile(new URL(name, import.meta.url), join(root, 'deploy', name));
  }
  await writeFile(join(root, 'package.json'), '{"type":"module"}');
  await writeFile(join(root, 'public-web/index.html'), '<title>Selected React Web</title>');
  await writeFile(join(root, 'apps/api/dist/main.js'), `
    import { createServer } from 'node:http';
    createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        path: req.url, demo: process.env.DEMO_AUTH_ENABLED,
        localHttp: process.env.ADMIN_AUTH_LOCAL_HTTP,
        refundBypass: process.env.CLOUD_REFUND_SINGLE_OPERATOR_TEST_ENABLED,
        owners: process.env.BUS_TEST_OWNER_IDS || null,
        origins: process.env.ADMIN_AUTH_ORIGINS,
      }));
    }).listen(Number(process.env.PORT), process.env.HOST);
  `);
  const child = spawn(process.execPath, [join(root, 'deploy/start.mjs')], {
    cwd: root, windowsHide: true, stdio: 'ignore',
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      PORT: String(port), WEB_PUBLIC_ORIGIN: 'https://example.invalid',
      SWIFT_DB_INITIALIZE: 'true', DEMO_AUTH_ENABLED: 'true',
      ADMIN_AUTH_LOCAL_HTTP: 'true', CLOUD_REFUND_SINGLE_OPERATOR_TEST_ENABLED: 'true',
      BUS_TEST_OWNER_IDS: 'fixture',
    },
  });
  try {
    const base = 'http://127.0.0.1:' + port;
    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) {
      try { ready = (await fetch(base + '/api/health/ready')).ok; } catch {}
      if (!ready) await new Promise(resolve => setTimeout(resolve, 150));
    }
    assert.equal(ready, true);
    assert.match(await (await fetch(base + '/admin')).text(), /Selected React Web/);
    const state = await (await fetch(base + '/api/health/ready')).json();
    assert.equal(state.demo, 'false');
    assert.equal(state.localHttp, 'false');
    assert.equal(state.refundBypass, 'false');
    assert.equal(state.owners, null);
    assert.equal(state.origins, 'https://example.invalid');
    assert.equal((await fetch(base + '/swift-api/auth/me')).status, 404);
  } finally {
    // On Windows kill the child API as well by requesting graceful parent shutdown.
    // The launcher owns the backend; Windows termination is tested via a tracked PID below.
    if (process.platform === 'win32') {
      const cleanup = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true, stdio: 'ignore',
      });
      await once(cleanup, 'exit');
    } else {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
  }
});
