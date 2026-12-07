import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Principal } from './access.js';
import { scopeSql } from './admin-business-policy.js';
import { moneyPrincipal } from './cloud-money-validation.js';
import type { CloudTicketStore } from './cloud-ticket-store.js';
import type { CloudRefund } from './cloud-ticket-types.js';
import { refreshStaffPrincipal } from './staff-identity.js';
import { staffIdentityEnabled } from './staff-permissions.js';

const permissions = ['admin.refunds.review', 'admin.refunds.execute'];

export async function readVisibleRefunds(store: CloudTicketStore, actor: Principal, id?: string) {
  const own = actor.role === 'USER';
  const managed = !own && staffIdentityEnabled();
  if (own) moneyPrincipal(actor, 'USER', 'own.support');
  else if (managed) {
    if (actor.demo || actor.role !== 'ADMIN' || !actor.staff) throw new ForbiddenException('请核验员工身份');
  } else {
    const permission = permissions.find(code => actor.identity.permissions.includes(code)) ?? permissions[0];
    moneyPrincipal(actor, 'ADMIN', permission);
  }
  return store.read(async (tx, appid) => {
    const args = [appid];
    const current = managed ? await refreshStaffPrincipal(tx, appid, actor) : actor;
    const filters = ['r.appid=$1'];
    let join = '';
    if (managed) {
      join = ' JOIN cloud_bus_orders o ON o.appid=r.appid AND o.id=r.order_id';
      filters.push(scopeSql(current, permissions, args));
    }
    if (own) {
      args.push(current.identity.id);
      filters.push('r.owner_id=$' + args.length);
    }
    if (id !== undefined) {
      args.push(id);
      filters.push('r.id=$' + args.length);
    }
    const { rows } = await tx.query<{ id: string; body: string }>(
      'SELECT r.id,r.body FROM cloud_bus_refunds r' + join + ' WHERE ' + filters.join(' AND ')
      + ' ORDER BY r.updated_ms DESC,r.id DESC LIMIT 100', args,
    );
    const refunds = rows.map(row => store.open<CloudRefund>('refund', appid, row.id, row.body));
    if (own && refunds.some(refund => refund.ownerId !== current.identity.id)) {
      throw new NotFoundException('退票申请不存在');
    }
    if (id !== undefined && !refunds.length) throw new NotFoundException('退票申请不存在');
    const granted = (code: string) => !own && (managed
      ? current.staff!.grants.some(g => g.role === 'ADMIN' && g.permission === code
        && ((g.scope.kind === 'PLATFORM' && g.scope.id === '*') || g.scope.kind === 'TRIP'))
      : current.identity.permissions.includes(code));
    return { actorId: current.identity.id, user: own, canReview: granted(permissions[0]), canExecute: granted(permissions[1]), refunds };
  });
}
