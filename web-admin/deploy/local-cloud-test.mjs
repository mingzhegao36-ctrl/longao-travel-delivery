import { readFile, writeFile } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createGateway } from './gateway.mjs';
import assert from 'node:assert/strict';
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const mysql = require('mysql2/promise');
const cwd = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(await readFile(process.env.LOCALAPPDATA + '/SwiftBus/local-api/local.json', 'utf8'));
const ports = execFileSync('powershell.exe', ['-NoProfile', '-Command',
  '(Get-NetTCPConnection -State Listen | Where-Object { $_.OwningProcess -in (Get-Process mysqld).Id }).LocalPort -join ","'],
{ encoding: 'utf8', windowsHide: true }).trim().split(',').map(Number);
let dbPort;
for (const port of ports) {
  try {
    const db = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password: config.root });
    const [rows] = await db.query("SHOW DATABASES LIKE 'swiftbus_local'");
    await db.end();
    if (rows.length) { dbPort = port; break; }
  } catch {}
}
assert.ok(dbPort, 'isolated local database must be running');
const [email, password] = (await readFile(process.env.LOCALAPPDATA + '/SwiftBus/local-api/login.txt', 'utf8')).trim().split(/\r?\n/);
const [staff, secret] = (await readFile(cwd + '.local/longao-login.txt', 'utf8')).trim().split(/\r?\n/);
const origin = 'http://127.0.0.1:5197';
const env = { ...process.env, NODE_ENV: 'production', SWIFT_DB_HOST: '127.0.0.1', SWIFT_DB_PORT: String(dbPort),
  SWIFT_DB_NAME: 'swiftbus_test', SWIFT_DB_USER: 'root', SWIFT_DB_PASSWORD: config.root,
  SWIFT_BOOTSTRAP_EMAIL: email, SWIFT_BOOTSTRAP_PASSWORD: password, SWIFT_API_PORT: '5199',
  SWIFT_COOKIE_PATH: '/swift-api', SWIFT_PUBLIC_ORIGIN: origin, SWIFT_HOME_ADMIN_EMAILS: email,
  LONGAO_INTERNAL_API: 'http://127.0.0.1:3297/api/', LONGAO_HOME_STAFF_USERNAME: staff,
  LONGAO_HOME_STAFF_PASSWORD: secret };
async function run(args, extra = {}) {
  const child = spawn(process.execPath, args, { cwd, env: { ...env, ...extra }, stdio: 'inherit', windowsHide: true });
  assert.equal((await once(child, 'exit'))[0], 0, args.join(' '));
}
await run(['backend/cloud-init.mjs']);
await run(['backend/cloud-init.mjs']);
const backend = spawn(process.execPath, ['backend/dist/main.js'], { cwd, env, stdio: 'ignore', windowsHide: true });
const gateway = createGateway({ root: cwd + '.local/cloud-web', longaoPort: 3297, swiftPort: 5199, publicOrigin: origin })
  .listen(5200, '127.0.0.1');
await once(gateway, 'listening');
try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try { ready = (await fetch('http://127.0.0.1:5200/swift-api/auth/me')).ok; } catch {}
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.ok(ready);
  const base = 'http://127.0.0.1:5200';
  const headers = { Origin: origin, 'Content-Type': 'application/json' };
  const login = await fetch(base + '/swift-api/auth/login', { method: 'POST', headers, body: JSON.stringify({ email, password }) });
  assert.equal(login.status, 201);
  assert.match(login.headers.get('set-cookie'), /Path=\/swift-api; HttpOnly; SameSite=Strict; Secure/);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const home = await fetch(base + '/swift-api/mini-home', { headers: { ...headers, Cookie: cookie } });
  assert.equal(home.status, 200, 'production Swift bridge must reach real local Longao API');
  const catalog = await home.json();
  assert.ok(catalog.settings.entries.length > 0);
  const save = await fetch(base + '/swift-api/mini-home', {
    method: 'POST', headers: { ...headers, Cookie: cookie }, body: JSON.stringify(catalog.settings),
  });
  assert.equal(save.status, 201, 'same settings can be saved through the cloud gateway');
  assert.equal((await fetch(base + '/api/health/ready')).status, 200);
  assert.equal((await fetch(base + '/longao-api/admin-auth/csrf', { headers })).status, 200);
  assert.equal((await fetch(base + '/swift-api/auth/logout', { method: 'POST', headers: { Cookie: cookie } })).status, 403);
  await run(['--test', 'backend/test/local-api.test.mjs', 'backend/test/business.test.mjs'], {
    SWIFT_TEST_BASE: base + '/swift-api', SWIFT_TEST_ORIGIN: origin,
  });
  await writeFile(cwd + '.local/cloud-integration-result.json', JSON.stringify({
    passed: true, database: 'isolated local MySQL swiftbus_test',
    checks: ['idempotent schema initialization', 'production Secure cookie', 'Web login',
      'real Longao homepage read/save bridge', 'mini API and staff CSRF proxy',
      'missing Origin rejected', 'catalog and full business regression'],
    boundary: 'HTTP transport for local test only; real HTTPS/cloud/WeChat payment not tested',
  }, null, 2));
  console.log('CLOUD CONNECTION INTEGRATION PASSED');
} finally {
  gateway.closeAllConnections();
  await new Promise(resolve => gateway.close(resolve));
  backend.kill();
  await once(backend, 'exit');
}

