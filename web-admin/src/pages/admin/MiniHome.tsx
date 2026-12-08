import { useCallback, useEffect, useState } from 'react';
import { AdminLayout } from '@/components/AdminLayout';
import { useLongaoAuth } from '@/hooks/longao-auth-context';

interface Entry { title?: string; key: string; icon: string; visible: boolean }
interface Settings {
  version: number;
  background: string;
  entries: Entry[];
  featuredRouteIds?: string[];
  appearance?: { layout: 'standard' | 'compact'; images: Record<string, string> };
}
interface HomeRoute { id: string; name: string; tripCount: number; nextDate: string; bookingAccess: string }
interface Catalog { settings: Settings; names: Record<string, string>; backgrounds: string[]; routes: HomeRoute[] }
const titles: Record<string, string> = {
  'service-bus-snow': '直通车雪景', 'hero-harbin-snow': '哈尔滨雪景',
  'snow-hero': '冬日风景',
};
const field = 'rounded-lg border border-outline-variant bg-surface px-3 py-2 text-sm';
const action = 'text-sm font-medium text-primary hover:underline';
const primary = 'rounded-lg bg-primary px-5 py-2 text-primary-foreground disabled:opacity-50';
const defaults = { layout: 'standard' as const, images: {} as Record<string, string> };

async function prepareImage(file: File, banner: boolean) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw Error('请选择 JPG、PNG 或 WebP 图片');
  if (file.size > 16 * 1024 * 1024) throw Error('请选择小于 16 MB 的图片');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, (banner ? 960 : 100) / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw Error('无法读取图片');
    const limit = banner ? 48000 : 3500;
    while (canvas.width > 0 && canvas.height > 0) {
      if (banner) {
        context.fillStyle = 'white';
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL(banner ? 'image/jpeg' : 'image/png', 0.78);
      if (image.length <= limit) return image;
      canvas.width = Math.floor(canvas.width * 0.8);
      canvas.height = Math.floor(canvas.height * 0.8);
    }
    throw Error('图片压缩失败，请重新选择');
  } finally { bitmap.close(); }
}

export default function MiniHome() {
  const { api } = useLongaoAuth();
  const [catalog, setCatalog] = useState<Catalog>();
  const [draft, setDraft] = useState<Settings>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [selected, select] = useState('');
  const [dragging, drag] = useState('');
  const [dirty, setDirty] = useState(false);
  const style = draft?.appearance ?? defaults;
  const featured = draft?.featuredRouteIds ?? [];
  const load = useCallback(async () => {
    if (!api) return;
    const result = await api.request<Catalog>('/admin/mini-home');
    const { names, backgrounds } = result;
    if (!names || typeof names !== 'object' || Array.isArray(names) || !Object.keys(names).length
      || Object.entries(names).some(([key, title]) => !key.trim() || typeof title !== 'string' || !title.trim())) {
      throw new Error('首页入口配置无效，请重新载入');
    }
    if (!Array.isArray(backgrounds) || !backgrounds.length
      || backgrounds.some(key => typeof key !== 'string' || !key.trim())) {
      throw new Error('首页横幅配置无效，请重新载入');
    }
    const keysInOrder = Object.keys(names);
    const settings = result.settings;
    const background = backgrounds.includes(settings.background) ? settings.background : backgrounds[0];
    const entries: Entry[] = [];
    for (const item of settings.entries) {
      if (!item || !keysInOrder.includes(item.key) || entries.some(entry => entry.key === item.key)) continue;
      const { key, title, visible } = item;
      entries.push({ key, title, visible, icon: keysInOrder.includes(item.icon) ? item.icon : key });
    }
    for (const key of keysInOrder) {
      if (entries.some(entry => entry.key === key)) continue;
      const next = entries.findIndex(entry => keysInOrder.indexOf(entry.key) > keysInOrder.indexOf(key));
      entries.splice(next < 0 ? entries.length : next, 0, { key, icon: key, visible: true });
    }
    const appearance = settings.appearance;
    const images = Object.fromEntries(Object.entries(appearance?.images ?? {})
      .filter(([key]) => key === 'banner' || keysInOrder.includes(key)));
    setCatalog(result);
    select('');
    setDraft({ ...settings, entries, background, appearance: appearance && { ...appearance, images } });
    setDirty(false);
  }, [api]);
  useEffect(() => {
    load().catch(e => setMessage(e.message));
  }, [load]);
  async function perform(work: () => Promise<void>) {
    setBusy(true); setMessage('');
    try { await work(); } catch (error) {
      setMessage(error instanceof Error ? error.message : '操作失败，请重试');
    } finally { setBusy(false); }
  }
  function edit(next: Settings) { setDraft(next); setDirty(true); setMessage(''); }
  const entry = draft?.entries.find(item => item.key === selected);
  function update(patch: Partial<Entry>) {
    if (draft) edit({ ...draft, entries: draft.entries.map(item => item.key === selected ? { ...item, ...patch } : item) });
  }
  function move(from: string, to: number) {
    if (!draft) return;
    const entries = [...draft.entries];
    const index = entries.findIndex(item => item.key === from);
    if (index < 0 || index === to || to < 0 || to >= entries.length) return;
    entries.splice(to, 0, entries.splice(index, 1)[0]);
    edit({ ...draft, entries });
  }
  function setImage(key: string, value: string) {
    if (!draft) return;
    edit({ ...draft, appearance: { ...style, images: { ...style.images, [key]: value } } });
  }
  function toggleRoute(id: string, checked: boolean) {
    if (!draft || (checked && featured.length >= 5)) return;
    const featuredRouteIds = checked ? [...new Set([...featured, id])] : featured.filter(value => value !== id);
    edit({ ...draft, featuredRouteIds });
  }
  function moveRoute(index: number, delta: number) {
    if (!draft || index + delta < 0 || index + delta >= featured.length) return;
    const featuredRouteIds = [...featured];
    featuredRouteIds.splice(index + delta, 0, featuredRouteIds.splice(index, 1)[0]);
    edit({ ...draft, featuredRouteIds });
  }
  function upload(key: string, label: string) {
    return <label className={action + ' cursor-pointer focus-within:ring-2'}>
      {label}<input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" aria-label={label}
        onChange={e => {
          const file = e.target.files?.[0]; e.target.value = '';
          if (file) void perform(async () => setImage(key, await prepareImage(file, key === 'banner')));
        }} />
    </label>;
  }
  return <AdminLayout><main className="mx-auto max-w-6xl space-y-6">
    <h1 className="text-2xl font-bold">小程序首页</h1>
    {message && <p role="status">{message}</p>}
    <button className={action} disabled={busy} onClick={() => {
      if (!dirty || window.confirm('放弃尚未保存的修改？')) void perform(load);
    }}>重新载入</button>
    {catalog && draft && <fieldset disabled={busy} className="max-w-3xl">
      <div className="space-y-5">
        <label className="flex items-center justify-between">首页样式
          <select className={field} value={style.layout} onChange={e => edit({ ...draft, appearance: { ...style, layout: e.target.value as 'standard' | 'compact' } })}>
            <option value="standard">标准</option><option value="compact">紧凑</option>
          </select>
        </label>
        <div className="flex flex-wrap items-center gap-3"><span className="mr-auto">首页横幅</span>
          <select aria-label="首页横幅" className={field} value={style.images.banner ? 'custom' : draft.background}
            onChange={e => {
              const images = { ...style.images }; delete images.banner;
              edit({ ...draft, background: e.target.value, appearance: { ...style, images } });
            }}>
            {style.images.banner && <option value="custom">自选照片</option>}
            {catalog.backgrounds.map(k => <option key={k} value={k}>{Object.prototype.hasOwnProperty.call(titles, k) ? titles[k] : k}</option>)}
          </select>{upload('banner', '更换横幅')}
        </div>
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">首页菜单</h2>
        </div>
        <div>{draft.entries.map((item, index) => {
          return <div key={item.key} onDragOver={e => e.preventDefault()} onDrop={e => {
            e.preventDefault(); move(dragging, index); drag('');
          }} className="flex items-center gap-3 border-b border-outline-variant py-2">
            <span draggable onDragStart={e => { drag(item.key); e.dataTransfer.setData('text/plain', item.key); }}
              onDragEnd={() => drag('')} title="拖动排序" className="cursor-grab text-outline">⠿</span>
            <button onClick={() => select(item.key)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
              <img src={style.images[item.key] || '/mini-home/' + item.icon + '.svg'} alt="" className="h-6 w-6 object-contain"/>
              <span className="flex-1 truncate">{item.title || catalog.names[item.key] || '新入口'}</span>
              {!item.visible && <small>已隐藏</small>}
              <span className="text-sm text-outline">{catalog.names[item.key]}</span> ›
            </button>
          </div>;
        })}</div>
        {entry && <div className="space-y-3 border-y border-outline-variant py-4">
          <div className="flex items-center justify-between"><strong>编辑入口</strong>
            <button className={action} onClick={() => select('')}>收起</button></div>
          <label className="flex items-center gap-3">名称<input autoFocus key={selected} aria-label="入口名称" placeholder="输入菜单名称" className={field} maxLength={32}
            value={entry.title ?? catalog.names[entry.key] ?? ''} onChange={e => update({ title: e.target.value })}/></label>
          <div className="flex flex-wrap items-center gap-3">图标
            <img src={style.images[entry.key] || '/mini-home/' + entry.icon + '.svg'} alt="" className="h-6 w-6 object-contain" />
            {upload(entry.key, '上传图标')}</div>
          <div className="flex items-center gap-4">
            <label><input type="checkbox" checked={entry.visible} onChange={e => update({visible:e.target.checked})}/> 显示</label>
            <button className={action} disabled={draft.entries[0] === entry} onClick={() => move(entry.key,draft.entries.indexOf(entry)-1)}>上移</button>
            <button className={action} disabled={draft.entries[draft.entries.length - 1] === entry} onClick={() => move(entry.key,draft.entries.indexOf(entry)+1)}>下移</button>
          </div>
        </div>}
        <section className="space-y-3 rounded-xl border border-outline-variant p-4">
          <h2 className="font-semibold">首页热门直通车（最多选 5 条）</h2>
          <p className="text-sm text-on-surface-variant" role="status">
            已选 {featured.length}/5 条。小程序按此顺序展示可售线路，未勾选时隐藏「热门直通车」。
          </p>
          {featured.map((id, index) => <div key={id} className="flex flex-wrap items-center gap-3">
            <span className="mr-auto">{index + 1}. {catalog.routes.find(route => route.id === id)?.name || '线路已停用或移除'}</span>
            <button className={action + ' min-h-11 disabled:opacity-50'} disabled={index === 0}
              aria-label={'上移线路 ' + (index + 1)} onClick={() => moveRoute(index, -1)}>上移</button>
            <button className={action + ' min-h-11 disabled:opacity-50'} disabled={index === featured.length - 1}
              aria-label={'下移线路 ' + (index + 1)} onClick={() => moveRoute(index, 1)}>下移</button>
            <button className={action + ' min-h-11'} aria-label={'取消线路 ' + (index + 1)}
              onClick={() => toggleRoute(id, false)}>取消</button>
          </div>)}
          {!catalog.routes.length && <p className="text-sm">暂无启用的直通车线路。</p>}
          {catalog.routes.map(route => <label key={route.id}
            className="flex min-h-11 items-center gap-3 border-t border-outline-variant py-2">
            <input type="checkbox" checked={featured.includes(route.id)}
              disabled={!featured.includes(route.id) && featured.length >= 5}
              onChange={event => toggleRoute(route.id, event.target.checked)} />
            <span className="flex-1">{route.name}</span>
            <span className="text-sm text-on-surface-variant">
              {route.tripCount} 个可售班次{route.nextDate ? ' · 最近 ' + route.nextDate : ''}
              {route.tripCount === 0 ? ' · 暂无可售班次，首页暂不展示' : ''}
              {route.bookingAccess !== 'PUBLIC' ? ' · 未公开售票' : ''}
            </span>
          </label>)}
        </section>
        <button disabled={!dirty || busy} className={primary} onClick={() => void perform(async () => {
          if (!api) throw new Error('请重新登录后保存');
          const saved = await api.request<Settings>('/admin/mini-home', 'POST', draft);
          setDraft(saved);
          setDirty(false);
          setMessage('已保存，返回小程序首页或下拉刷新即可查看');
        })}>保存首页设置</button>
      </div>
    </fieldset>}
  </main></AdminLayout>;
}
