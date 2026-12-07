import { isSelfRefundReview } from './self-refund-policy.js';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Principal } from './access.js';
import type { CloudRefund, MoneyContext } from './cloud-ticket-types.js';
import { moneyPrincipal } from './cloud-money-validation.js';
import { refreshStaffPrincipal, requireKnownStaffActor, sameStaffActor } from './staff-identity.js';
import { allowed } from './admin-business-policy.js';
import type { AdminRequest } from './admin-http.js';
import { session } from './admin-session.js';
import { allowsTestRefundSelfExecution } from './cloud-refund-test-policy.js';
import { requireStaffPermission, staffIdentityEnabled } from './staff-permissions.js';

export function refundStaffCandidate(p: Principal, permission: string) {
  if (!p.staff) return moneyPrincipal(p, 'ADMIN', permission);
  if (p.demo || p.role !== 'ADMIN') throw new ForbiddenException('无此退款操作身份');
  requireStaffPermission(p, permission, {}, true);
  return p.staff.canonicalActorId;
}
export async function currentRefundActor(ctx: MoneyContext, p: Principal, permission: string) {
  const current = await refreshStaffPrincipal(ctx.tx, ctx.appid, p, true);
  if (staffIdentityEnabled() && !current.staff) throw new ForbiddenException('请先完成退款员工身份核验与关联');
  refundStaffCandidate(current, permission);
  requireStaffPermission(current, permission, current.staff ? { tripId: ctx.order.selection.tripId } : {});
  return { principal: current, actor: current.staff?.canonicalActorId || current.identity.id };
}

// Only the designated Web account receives this deployment-scoped permission.
export function isWebRefundOwner(p: Principal) {
  return !p.demo && p.role === 'ADMIN' && p.staff?.source === 'WEB_STAFF'
    && allowed(p, ['admin.refunds.confirm-own-review']);
}

export function webRefundExecutionMode(p: Principal, tripId: string, sameReviewer: boolean) {
  if (!sameReviewer && allowed(p, ['admin.refunds.execute'], tripId)) return 'INDEPENDENT';
  if (sameReviewer && isWebRefundOwner(p) && allowed(p, ['admin.refunds.review'], tripId)) {
    return 'OWNER_CONFIRMED';
  }
  return null;
}

export async function refundExecutor(
  ctx: MoneyContext, original: Principal, r: CloudRefund, resume: boolean, req?: AdminRequest,
) {
  // Only the staff HTTP handler passes its actual request. Revalidate CSRF, recent login,
  // active staff/member/session versions and canonical grants under the money transaction lock.
  const principal = req
    ? (await session(ctx.tx, req, true, true, true)).principal
    : (await currentRefundActor(ctx, original, 'admin.refunds.execute')).principal;
  const actor = principal.staff?.canonicalActorId || principal.identity.id;
  if (req && (original.staff?.source !== 'WEB_STAFF' || original.tokenHash !== principal.tokenHash
    || original.staff.canonicalActorId !== actor || principal.staff?.appid !== ctx.appid)) {
    throw new ForbiddenException('退款办理会话已变化');
  }
  if (await sameStaffActor(ctx.tx, ctx.appid, r.ownerId, actor)) {
    throw new ConflictException('不能执行本人订单的退款');
  }
  if (!r.reviewedBy) throw new ConflictException('缺少原审核人员依据');
  const systemReview = isSelfRefundReview(r);
  if (!systemReview) await requireKnownStaffActor(ctx.tx, ctx.appid, r.reviewedBy);
  const sameReviewer = !systemReview && await sameStaffActor(ctx.tx, ctx.appid, r.reviewedBy, actor);
  if (req) {
    const tripId = ctx.order.selection.tripId;
    if (webRefundExecutionMode(principal, tripId, sameReviewer) === 'OWNER_CONFIRMED') {
      return { actor, principal, ownerConfirmed: true, testSelfExecution: false };
    }
    refundStaffCandidate(principal, 'admin.refunds.execute');
    requireStaffPermission(principal, 'admin.refunds.execute', { tripId });
  }
  const testSelfExecution = !req && !resume && r.reviewedBy === actor && actor === principal.identity.id
    && allowsTestRefundSelfExecution(principal, ctx.appid);
  if (sameReviewer && !testSelfExecution) throw new ConflictException('审核和执行必须由不同人员办理');
  return { actor, principal, ownerConfirmed: false, testSelfExecution };
}
