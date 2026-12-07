import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createGateway } from './gateway.mjs';

// SWIFT_PUBLIC_ORIGIN remains an accepted alias for already configured test services.
const publicOrigin = process.env.WEB_PUBLIC_ORIGIN || process.env.SWIFT_PUBLIC_ORIGIN;
if (!publicOrigin) throw new Error('Missing configuration: WEB_PUBLIC_ORIGIN');
const origin = new URL(publicOrigin);
if (origin.protocol !== 'https:' || origin.origin !== publicOrigin) {
  throw new Error('Web origin must be HTTPS without a trailing slash');
}
process.env.ADMIN_AUTH_ORIGINS = [...new Set([
  ...(process.env.ADMIN_AUTH_ORIGINS || '').split(',').filter(Boolean), origin.origin,
])].join(',');
process.env.NODE_ENV = 'production';
process.env.DEMO_AUTH_ENABLED = 'false';
process.env.ADMIN_AUTH_LOCAL_HTTP = 'false';
process.env.CLOUD_REFUND_SINGLE_OPERATOR_TEST_ENABLED = 'false';
delete process.env.BUS_TEST_OWNER_IDS;
const root = fileURLToPath(new URL('../', import.meta.url));
const longaoPort = 3301;
const child = spawn(process.execPath, ['apps/api/dist/main.js'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, PORT: String(longaoPort), HOST: '127.0.0.1' },
});
let stopping = false;
let gateway;
function stop(code) {
  if (stopping) return;
  stopping = true;
  gateway?.close();
  child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 1000);
}
child.once('error', () => stop(1));
child.once('exit', () => { if (!stopping) stop(1); });
process.once('SIGTERM', () => stop(0));
process.once('SIGINT', () => stop(0));
let ready = false;
for (let attempt = 0; attempt < 60 && !ready && !stopping; attempt++) {
  try {
    const response = await fetch('http://127.0.0.1:' + longaoPort + '/api/health/ready', {
      signal: AbortSignal.timeout(2000),
    });
    ready = response.ok;
  } catch {}
  if (!ready) await new Promise(resolve => setTimeout(resolve, 500));
}
if (!ready || stopping) {
  stop(1);
  throw new Error('Longao API readiness failed');
}
gateway = createGateway({ root: root + 'public-web', longaoPort });
gateway.on('error', () => stop(1));
gateway.listen(Number(process.env.PORT || 8080), '0.0.0.0');
