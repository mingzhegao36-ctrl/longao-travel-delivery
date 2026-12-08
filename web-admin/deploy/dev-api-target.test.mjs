import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveConfig } from 'vite';

test('the dashboard uses its configured API and isolated servers keep their explicit proxy', async t => {
  const env = {
    LONGAO_DEV_PORT: '49170',
    LONGAO_DEV_API_TARGET: 'http://127.0.0.1:49171',
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const inlineTarget = 'http://127.0.0.1:49172';
  async function resolvedProxy(port) {
    const config = await resolveConfig({
      mode: 'test',
      logLevel: 'silent',
      server: { port, proxy: {
        '/api': inlineTarget,
        '/longao-api': { target: inlineTarget },
      } },
    }, 'serve');
    return config.server.proxy;
  }
  const main = await resolvedProxy(Number(env.LONGAO_DEV_PORT));
  assert.equal(main['/api'], env.LONGAO_DEV_API_TARGET);
  assert.equal(main['/longao-api'].target, env.LONGAO_DEV_API_TARGET);
  assert.equal(main['/longao-api'].rewrite('/longao-api/admin/catalog'), '/api/admin/catalog');
  const isolated = await resolvedProxy(49173);
  assert.equal(isolated['/api'], inlineTarget);
  assert.equal(isolated['/longao-api'].target, inlineTarget);
});
