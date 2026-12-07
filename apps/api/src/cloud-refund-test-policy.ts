import type { Principal } from './access.js';

// Provisional, explicitly approved test exception. These are scope identifiers,
// not credentials. Never replace this exact scope with a configurable allowlist.
export const refundTestScope = Object.freeze({
  actorId: 'd5a74dc8-4726-4a08-bbff-8b2236554ebb',
  environmentId: 'longao-test-d7g54t8aa2fc07d2b',
  appId: 'wx4eea59a2b7f7596b',
  policy: 'TEST_SINGLE_OPERATOR_V1' as const,
});

export function allowsTestRefundSelfExecution(p: Principal, appid: string): boolean {
  // NODE_ENV=production also applies to test cloud containers. Use the platform
  // environment identity AND an explicit deployment purpose; absent means deny.
  return process.env.CLOUD_REFUND_SINGLE_OPERATOR_TEST_ENABLED === 'true'
    && process.env.DEPLOYMENT_STAGE === 'test'
    && process.env.CBR_ENV_ID === refundTestScope.environmentId
    && process.env.DATABASE_DRIVER === 'mysql'
    && process.env.WECHAT_APP_ID === refundTestScope.appId
    && appid === refundTestScope.appId
    && p.identity.id === refundTestScope.actorId
    && !p.demo
    && p.identity.enabled
    && p.role === 'ADMIN'
    && p.identity.roles.includes('ADMIN')
    && p.identity.permissions.includes('admin.refunds.review')
    && p.identity.permissions.includes('admin.refunds.execute');
}
