import {
  Activity, BadgeCheck, BusFront, CalendarDays, CalendarRange, FileText,
  Handshake, Headset, House, LayoutDashboard, MapPin, MessagesSquare, Route, Settings2, ShieldCheck,
  Ticket, UsersRound, Wallet, type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const adminPageIcons: Record<string, LucideIcon> = {
  overview: LayoutDashboard, orders: Ticket, refunds: Wallet, users: UsersRound, 'mini-home': House,
  schedules: CalendarDays, 'batch-schedules': CalendarRange, routes: Route, buses: BusFront,
  drivers: BadgeCheck, stations: MapPin, rules: Settings2, content: FileText, support: MessagesSquare,
  partners: Handshake, 'journey-care': Headset, security: ShieldCheck, system: Activity,
};
export function AdminPageIcon({ page }: { page: string }) {
  const Icon = adminPageIcons[page];
  return Icon ? <Icon size={20} aria-hidden="true" className="shrink-0" /> : null;
}

export const panel = 'rounded-2xl border border-outline-variant/40 bg-surface-container/40 p-6 backdrop-blur-xl shadow-sm';
export const field = 'min-h-11 w-full rounded-xl border border-outline-variant bg-surface px-4 py-2 text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary';
export const primaryButton = 'min-h-11 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-primary/15 transition hover:opacity-90 disabled:opacity-50';
export const secondaryButton = 'inline-flex items-center justify-center min-h-11 rounded-xl border border-outline-variant px-4 py-2 text-sm font-medium text-on-surface hover:bg-surface-container-high disabled:opacity-50';
export const actionLinkButton = 'inline-flex min-h-9 items-center whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium text-primary transition hover:bg-primary/10 disabled:opacity-50';

export type BannerNotice = { text: string; tone: 'info' | 'error' };

export function StatusBanner({ children, tone = 'info', id, className = '' }: {
  children: ReactNode; tone?: BannerNotice['tone']; id?: string; className?: string;
}) {
  const color = tone === 'error' ? 'border-error/30 bg-error/5 text-error' : 'border-primary/30 bg-primary/5 text-primary';
  return <p id={id} role={tone === 'error' ? 'alert' : 'status'}
    className={`rounded-xl border px-4 py-3 text-sm leading-6 ${color} ${className}`}>{children}</p>;
}

const badgeColors = {
  ok: 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
  info: 'bg-primary/10 text-primary',
  warn: 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
  bad: 'bg-error/10 text-error',
  neutral: 'bg-surface-container-high text-on-surface-variant',
};
type BadgeTone = keyof typeof badgeColors;
const stateTones: Record<string, BadgeTone> = {
  PAID: 'ok', ISSUED: 'ok', SUCCEEDED: 'ok', CHECKED_IN: 'ok', ANSWERED: 'ok', ACCEPTED: 'info',
  PENDING: 'warn', SUBMITTED: 'warn', COORDINATION: 'warn', OPEN: 'warn', PROPOSED: 'warn', REFUND_PENDING: 'warn',
  APPROVED: 'info', PROCESSING: 'info', REFUNDED: 'info', READY: 'info', SENDING: 'info', CLOSING: 'info', UNKNOWN: 'bad', REJECTED: 'bad', REVIEW: 'bad', FAILED: 'bad',
};
export function StatusBadge({ children, tone, state, dot = false }: {
  children: ReactNode; tone?: BadgeTone; state?: string; dot?: boolean;
}) {
  const color = badgeColors[tone ?? stateTones[state ?? ''] ?? 'neutral'];
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ${color}`}>
    {dot && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />}{children}
  </span>;
}

export function BusinessHeading({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
    <div><h1 className="mb-2 font-h1 text-3xl font-bold tracking-tight text-on-surface md:text-4xl">{title}</h1>
      <p className="text-sm text-on-surface-variant md:text-base">{description}</p></div>{children}
  </div>;
}
export function BusinessModal({ title, children, close }: { title: string; children: ReactNode; close(): void }) {
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto rounded-2xl border-outline-variant bg-surface p-6 text-on-surface">
      <DialogHeader><DialogTitle className="text-2xl">{title}</DialogTitle></DialogHeader>{children}
    </DialogContent>
  </Dialog>;
}
export function BusinessTable({ headings, children, empty }: { headings: string[]; children: ReactNode; empty?: string }) {
  return <div className="overflow-hidden rounded-2xl border border-outline-variant/40 bg-surface-container/40 backdrop-blur-xl">
    <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <thead className="border-b border-outline-variant bg-surface-container-high/50 text-xs uppercase tracking-wide text-on-surface-variant"><tr>{headings.map(label => <th key={label} className="whitespace-nowrap px-4 py-3 font-semibold lg:px-5">{label}</th>)}</tr></thead>
      <tbody className="divide-y divide-outline-variant/40 [&_td]:px-4 [&_td]:py-4 lg:[&_td]:px-5 [&_tr]:transition-colors [&_tr:hover]:bg-surface-container-high/40">{children}</tbody>
    </table></div>{empty && <p className="p-10 text-center text-sm text-on-surface-variant">{empty}</p>}
  </div>;
}
