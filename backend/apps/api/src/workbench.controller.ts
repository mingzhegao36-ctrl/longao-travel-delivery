import { Controller, ForbiddenException, Get, Headers, Inject, NotFoundException, Param } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { canUse, modules, type Principal } from './access.js';
import { records, type WorkRecord } from './demo-data.js';
import { CatalogService } from './catalog.service.js';
import { merchantStatus } from './operations-policy.js';
import { cloudBusConfigured } from './cloud-bus-storage.js';
import { travellerKeyConfigured } from './traveller-crypto.js';

function belongs(p: Principal, r: WorkRecord) {
  if (p.role === 'USER') return r.ownerId === p.identity.id;
  if (p.role === 'MERCHANT') return r.merchantId === p.identity.merchantId;
  if (p.role === 'DRIVER') return r.driverId === p.identity.driverId;
  return p.role === 'ADMIN';
}
@Controller('workbench')
export class WorkbenchController {
  constructor(@Inject(AuthService) private readonly auth: AuthService,@Inject(CatalogService) private readonly catalog:CatalogService) {}
  private effective(p:Principal):Principal {
    if(!p.demo||p.role!=='MERCHANT'||!p.identity.merchantId)return p;
    const state=this.catalog.transaction(db=>merchantStatus(db,p.identity.merchantId!));
    return state?{...p,identity:{...p.identity,merchantApproved:state==='APPROVED'}}:p;
  }
  private module(p: Principal, key: string) {
    const module = modules.find(m => m.key === key);
    if (!module) throw new NotFoundException('模块不存在');
    if (!canUse(p, module)) throw new ForbiddenException('当前身份无权访问此模块');
    return module;
  }
  @Get() async dashboard(@Headers('authorization') header?: string) {
    const p = this.effective(await this.auth.authenticate(header));
    const cloudMoney = cloudBusConfigured() && process.env.CLOUD_TICKETING_ENABLED === 'true';
    const cloudCheckin = cloudMoney && process.env.CLOUD_CHECKIN_ENABLED === 'true';
    const items = modules.filter(m => m.role === p.role).map(m => ({ ...m, available: (p.demo || (m.key.startsWith('trip-changes-') && cloudBusConfigured()) || (m.key === 'journeys' && cloudBusConfigured()) || (m.key.startsWith('refunds-') && cloudMoney) || (m.key.startsWith('checkin-') && cloudCheckin) || (m.key === 'catalog' && process.env.CATALOG_STORE === 'mysql' && process.env.DATABASE_DRIVER === 'mysql') || (m.key === 'travellers' && process.env.TRAVELLER_STORE === 'mysql' && process.env.DATABASE_DRIVER === 'mysql' && travellerKeyConfigured())) && canUse(p, m) }));
    const visible = p.demo ? records.filter(r => !['dispatch','tasks','exceptions'].includes(r.module) && items.some(m => m.key === r.module && m.available) && belongs(p, r)) : [];
    return { profile: this.auth.profile(p), modules: items,
      notice: p.demo && p.role === 'MERCHANT' && !p.identity.merchantApproved
        ? '商家尚未审核通过，经营功能暂未开放' : '',
      stats: [{ label: p.demo ? '示例记录' : '业务记录', value: String(visible.length) }, { label: '可用模块', value: String(items.filter(m => m.available).length) }, { label: '当前身份', value: this.auth.profile(p).roleName }],
      recent: visible.slice(0, 3), dataMode: p.demo ? 'demo' : 'empty' };
  }
  @Get('modules/:key') async list(@Headers('authorization') header: string | undefined, @Param('key') key: string) {
    const p = this.effective(await this.auth.authenticate(header));
    const module = this.module(p, key);
    return { module, demo: p.demo, records: p.demo ? records.filter(r => r.module === key && belongs(p, r)) : [],
      note: p.demo ? '本地工作台仅展示有权查看的示例记录。' : '' };
  }
  @Get('modules/:key/records/:id') async detail(@Headers('authorization') header: string | undefined, @Param('key') key: string, @Param('id') id: string) {
    const p = this.effective(await this.auth.authenticate(header));
    this.module(p, key);
    const record = p.demo ? records.find(r => r.module === key && r.id === id && belongs(p, r)) : undefined;
    if (!record) throw new NotFoundException('记录不存在或无权访问');
    return { record, demo: p.demo };
  }
}
