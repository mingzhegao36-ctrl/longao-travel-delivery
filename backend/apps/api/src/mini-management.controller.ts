import { BadRequestException, Body, ConflictException, Controller, Get, Header, Post, Req, UseFilters } from '@nestjs/common';
import { DatabaseService } from './database.service.js';
import { requireBusiness } from './admin-business-policy.js';
import { AdminBusinessErrors } from './admin-business-errors.js';
import { config, type AdminRequest } from './admin-http.js';
import { session, audit } from './admin-session.js';
import { CloudCatalogService } from './cloud-catalog.service.js';
import { homeRouteDirectory, homeRouteSummaries, validateFeaturedRoutes } from './mini-home-routes.js';

const names: Record<string, string> = {
  'bus': '旅游直通车',
  'rental': '龙奥租车',
  'charter': '旅游包车',
  'freight': '直通车运货',
  'official': '公务用车',
  'contact': '客服电话',
  'fuel': '实时油价',
  'transit': '克山公交',
  'rental-link': '租车一键通',
  'heilongjiang': '龘龙江',
  'bus-brothers': '巴士兄弟',
  'office': '内部办公',
};
const backgrounds = ['service-bus-snow', 'hero-harbin-snow', 'snow-hero'];
const defaults = {
  featuredRouteIds: [] as string[],
  background: backgrounds[0],
  entries: Object.keys(names).map(key => ({ key, visible: true, icon: key })),
};
type Appearance = { layout: 'standard' | 'compact'; images: Record<string, string> };
type Entry = typeof defaults.entries[number] & { title?: string };
type Settings = { background: string; entries: Entry[]; appearance?: Appearance; featuredRouteIds?: string[] };

function appearance(value: Appearance, keys: Set<string>): Appearance {
  if (!value || !['standard', 'compact'].includes(value.layout) || !value.images
    || typeof value.images !== 'object' || Array.isArray(value.images)) {
    throw new BadRequestException('请选择首页样式');
  }
  const images: Record<string, string> = {};
  let size = 0;
  for (const [key, image] of Object.entries(value.images)) {
    if ((key !== 'banner' && !keys.has(key)) || typeof image !== 'string'
      || !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)) {
      throw new BadRequestException('请选择 JPG 或 PNG 图片');
    }
    const bytes = Buffer.from(image.slice(image.indexOf(',') + 1), 'base64');
    const header = image.startsWith('data:image/png;') ? '89504e470d0a1a0a' : 'ffd8ff';
    if (!bytes.toString('hex', 0, header.length / 2).startsWith(header)) {
      throw new BadRequestException('图片内容无效');
    }
    size += image.length;
    images[key] = image;
  }
  if (size > 92000) throw new BadRequestException('图片总量过大，请缩小后重试');
  return { layout: value.layout, images };
}
type Row = { version: number; body: Settings | string };
function decode(row?: Row) {
  const settings: Settings = row ? (typeof row.body === 'string' ? JSON.parse(row.body) : row.body) : defaults;
  // Project older published settings onto the shortcuts and assets in the current package.
  const entries: Entry[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(settings.entries) ? settings.entries : []) {
    if (!entry || !Object.hasOwn(names, entry.key) || seen.has(entry.key)) continue;
    seen.add(entry.key);
    const icon = Object.hasOwn(names, entry.icon) ? entry.icon : entry.key;
    const title = typeof entry.title === 'string' ? entry.title.trim() : '';
    entries.push({ key: entry.key, visible: entry.visible === true, icon, ...(title && { title }) });
  }
  // Insert newly introduced entries in default order without reordering saved entries.
  const keysInOrder = Object.keys(names);
  for (const key of keysInOrder) {
    if (seen.has(key)) continue;
    const next = entries.findIndex(entry => keysInOrder.indexOf(entry.key) > keysInOrder.indexOf(key));
    entries.splice(next < 0 ? entries.length : next, 0, { key, visible: true, icon: key });
  }
  const background = backgrounds.includes(settings.background) ? settings.background : backgrounds[0];
  const appearance = settings.appearance;
  const keys = new Set(['banner', ...entries.map(entry => entry.key)]);
  const images = Object.fromEntries(Object.entries(appearance?.images ?? {}).filter(([key]) => keys.has(key)));
  const featuredRouteIds = Array.isArray(settings.featuredRouteIds)
    ? [...new Set(settings.featuredRouteIds.filter(id => typeof id === 'string'))].slice(0, 5) : [];
  return { background, entries, featuredRouteIds,
    ...(appearance && { appearance: { ...appearance, images } }), version: row?.version ?? 0 };
}

@Controller()
@UseFilters(AdminBusinessErrors)
export class MiniManagementController {
  constructor(private readonly db: DatabaseService, private readonly catalog: CloudCatalogService) {}

  @Get('mini/home')
  @Header('Cache-Control', 'no-store')
  async home() {
    const result = await this.db.query<Row>('SELECT version, body FROM mini_home_settings WHERE appid=$1', [process.env.WECHAT_APP_ID]);
    const settings = decode(result.rows[0]);
    const summaries = settings.featuredRouteIds.length && this.catalog.enabled()
      ? await homeRouteSummaries(this.catalog) : [];
    const available = new Map(summaries.filter(route => route.bookingAccess === 'PUBLIC' && route.tripCount > 0)
      .map(route => [route.id, route]));
    const recommendedRoutes = settings.featuredRouteIds.flatMap(id => {
      const route = available.get(id);
      return route ? [{ id, name: route.name, nextDate: route.nextDate }] : [];
    });
    const ids = recommendedRoutes.map(route => route.id);
    return { ...settings, featuredRouteIds: ids, recommendedRouteIds: ids, recommendedRoutes };
  }

  @Get('admin/mini-home')
  @Header('Cache-Control', 'no-store')
  async read(@Req() req: AdminRequest) {
    requireBusiness((await session(this.db, req)).principal, ['admin.content.publish']);
    const result = await this.db.query<Row>(
      'SELECT version, body FROM mini_home_settings WHERE appid=$1', [config().appid],
    );
    const settings = decode(result.rows[0]);
    const { summaries, archived } = await homeRouteDirectory(this.catalog);
    settings.featuredRouteIds = settings.featuredRouteIds.filter(id => !archived.has(id));
    return { settings, names, backgrounds, routes: summaries };
  }

  @Post('admin/mini-home')
  async save(@Req() req: AdminRequest, @Body() input: Settings & { version: number }) {
    return this.db.transaction(async tx => {
      const actor = (await session(tx, req, true, true, true)).principal;
      requireBusiness(actor, ['admin.content.publish']);
      if (!input || !Number.isSafeInteger(input.version) || !backgrounds.includes(input.background)
        || !Array.isArray(input.entries)
        || input.entries.some(e => !e || !Object.hasOwn(names, e.key)
          || !Object.hasOwn(names, e.icon) || typeof e.visible !== 'boolean')
        || new Set(input.entries.map(e => e.key)).size !== input.entries.length) {
        throw new BadRequestException('请重新选择菜单和图片');
      }
      const appid = config().appid;
      const selected = input.featuredRouteIds === undefined ? undefined
        : await validateFeaturedRoutes(tx, appid, input.featuredRouteIds);
      await tx.query(`INSERT INTO mini_home_settings(appid,version,body) VALUES($1,0,$2)
        ON DUPLICATE KEY UPDATE appid=appid`, [appid, JSON.stringify(defaults)]);
      const row = (await tx.query<Row>('SELECT version,body FROM mini_home_settings WHERE appid=$1 FOR UPDATE', [appid])).rows[0];
      if (row.version !== input.version) throw new ConflictException('首页已被修改，请重新载入');
      const stored = decode(row);
      const featuredRouteIds = selected ?? stored.featuredRouteIds;
      const style = input.appearance === undefined ? stored.appearance : appearance(input.appearance, new Set(input.entries.map(e => e.key)));
      const previous = new Map(stored.entries.map(entry => [entry.key, entry]));
      const entries = input.entries.map(({ key, visible, icon, title }) => {
        if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.length > 32)) {
          throw new BadRequestException('菜单名称须为 1 至 32 个字符');
        }
        const label = title?.trim() ?? previous.get(key)?.title;
        return { key, visible, icon, ...(label ? { title: label } : {}) };
      });
      const next = { ...(style ? { appearance: style } : {}), background: input.background, entries, featuredRouteIds };
      await tx.query('UPDATE mini_home_settings SET version=version+1,body=$2 WHERE appid=$1', [appid, JSON.stringify(next)]);
      await audit(tx, actor, 'mini.home.publish', 'home', '更新小程序首页', row.version, row.version + 1);
      return { ...next, version: row.version + 1 };
    });
  }
}
