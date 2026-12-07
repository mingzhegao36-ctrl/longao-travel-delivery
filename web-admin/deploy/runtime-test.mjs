import { readFile, cp, mkdir, symlink, open, writeFile } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const root = fileURLToPath(new URL('../', import.meta.url));
const longao = process.argv[2];
const { stage } = JSON.parse(await readFile(root + '.local/cloud-upload.json', 'utf8'));
const runtime = stage + '-runtime';
await cp(stage, runtime, { recursive: true });
await cp(longao + '/apps/api/dist', runtime + '/apps/api/dist', { recursive: true });
await cp(root + 'backend/dist', runtime + '/swift-backend/dist', { recursive: true });
await symlink(longao + '/node_modules', runtime + '/node_modules', 'junction');
await symlink(root + 'backend/node_modules', runtime + '/swift-backend/node_modules', 'junction');
const env = JSON.parse(await readFile(longao + '/.local/cloud-package-test-env.json', 'utf8'));
const config = JSON.parse(await readFile(process.env.LOCALAPPDATA + '/SwiftBus/local-api/local.json', 'utf8'));
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const mysql = require('mysql2/promise');
const ports = execFileSync('powershell.exe', ['-NoProfile', '-Command',
  '(Get-NetTCPConnection -State Listen | Where-Object { $_.OwningProcess -in (Get-Process mysqld).Id }).LocalPort -join ","'],
{ encoding: 'utf8', windowsHide: true }).trim().split(',').map(Number);
let port;
for (const value of ports) {
  try {
    const db = await mysql.createConnection({ host: '127.0.0.1', port: value, user: 'root', password: config.root });
    const [rows] = await db.query("SHOW DATABASES LIKE 'swiftbus_test'");
    await db.end();
    if (rows.length) { port = value; break; }
  } catch {}
}
assert.ok(port);
const [email, password] = (await readFile(process.env.LOCALAPPDATA + '/SwiftBus/local-api/login.txt', 'utf8')).trim().split(/\r?\n/);
const [staff, secret] = (await readFile(root + '.local/longao-login.txt', 'utf8')).trim().split(/\r?\n/);
const origin = 'https://cloud-test.example.invalid';
Object.assign(env, { SWIFT_DB_HOST: '127.0.0.1', SWIFT_DB_PORT: String(port),
  SWIFT_DB_NAME: 'swiftbus_test', SWIFT_DB_USER: 'root', SWIFT_DB_PASSWORD: config.root,
  SWIFT_PUBLIC_ORIGIN: origin, SWIFT_HOME_ADMIN_EMAILS: email, PORT: '5201',
  LONGAO_HOME_STAFF_USERNAME: staff, LONGAO_HOME_STAFF_PASSWORD: secret,
  ADMIN_AUTH_ORIGINS: origin, SWIFT_DB_INITIALIZE: 'false' });
const log = await open(root + '.local/cloud-runtime.log', 'w');
const child = spawn(process.execPath, ['deploy/start.mjs'], { cwd: runtime,
  env: { ...process.env, ...env }, stdio: ['ignore', log.fd, log.fd], windowsHide: true });
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) break;
    try { ready = (await fetch('http://127.0.0.1:5201/api/health/ready')).ok; } catch {}
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.ok(ready, 'packaged supervisor starts both real APIs');
  const base = 'http://127.0.0.1:5201';
  const html = await (await fetch(base + '/admin/mini-home')).text();
  assert.match(html, /assets\/index-/);
  const login = await fetch(base + '/swift-api/auth/login', { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  assert.equal(login.status, 201);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const home = await fetch(base + '/swift-api/mini-home', { headers: { Origin: origin, Cookie: cookie } });
  assert.equal(home.status, 200);
  assert.ok((await home.json()).settings.entries.length > 0);
  const csrf = await fetch(base + '/longao-api/admin-auth/csrf', { headers: { Origin: origin } });
  assert.equal(csrf.status, 200);
  assert.match(csrf.headers.get('set-cookie'), /__Host-longao_admin_csrf=.*; Path=\/;.*Secure/);
  await writeFile(root + '.local/cloud-runtime-result.json', JSON.stringify({
    passed: true, stage, checks: ['exact packaged startup supervisor', 'both production backends',
      'Longao MySQL readiness', 'new Web deep link', 'Swift secure login',
      'production staff credential bridge to real Longao homepage', 'Host-prefixed CSRF cookie preserved'],
    boundary: 'local Node runtime and isolated MySQL; container image build and cloud deployment not run',
  }, null, 2));
  console.log('PACKAGED RUNTIME PASSED');
} finally {
  // On Windows terminate the process tree, including the two child APIs.
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
  } else child.kill('SIGTERM');
  await log.close();
}

