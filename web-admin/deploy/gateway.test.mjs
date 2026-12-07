import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createGateway } from './gateway.mjs';
import { validateBuildInput } from './build-input.mjs';
const webRoot = fileURLToPath(new URL('../', import.meta.url));
test('cloud gateway keeps mini API, Web API, cookies, assets and deep links separate', async () => {
  const { directory: root } = await validateBuildInput(webRoot);
  const fake = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Set-Cookie', '__Host-longao_admin=test; Path=/; Secure; HttpOnly');
    res.end(JSON.stringify({ path: req.url, identity: req.headers['x-wx-openid'] || null }));
  }).listen(0, '127.0.0.1');
  await once(fake, 'listening');
  const port = fake.address().port;
  const app = createGateway({ root, longaoPort: port })
    .listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = 'http://127.0.0.1:' + app.address().port;
  try {
    assert.equal((await fetch(base + '/admin/mini-home')).status, 200);
    const html = await (await fetch(base + '/')).text();
    const asset = html.match(/src="([^"]+\.js)"/)[1];
    assert.match((await fetch(base + asset)).headers.get('content-type'), /javascript/);
    assert.equal((await fetch(base + '/missing.js')).status, 404);
    assert.equal((await fetch(base + '/.env')).status, 404);
    for (const [path, expected] of [['/api/health/live', '/api/health/live'],
      ['/longao-api/admin-auth/csrf', '/api/admin-auth/csrf']]) {
      const res = await fetch(base + path);
      assert.equal((await res.json()).path, expected);
      assert.match(res.headers.get('set-cookie'), /__Host-longao_admin=test; Path=\/; Secure/);
    }
    assert.equal((await fetch(base + '/swift-api/auth/me')).status, 404);
    assert.equal((await fetch(base + '/swift-api/auth/login', { method: 'POST' })).status, 404);
    const stripped = await (await fetch(base + '/longao-api/auth/me', { headers: { 'x-wx-openid': 'spoof' } })).json();
    assert.equal(stripped.identity, null);
  } finally {
    app.closeAllConnections();
    fake.closeAllConnections();
    await Promise.all([new Promise(resolve => app.close(resolve)), new Promise(resolve => fake.close(resolve))]);
  }
});

