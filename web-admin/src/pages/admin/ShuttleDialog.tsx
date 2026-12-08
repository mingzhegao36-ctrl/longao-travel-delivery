import { type ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

export function ShuttleDialog({ title, children, footer, close }: {
  title: string; children: ReactNode; footer?: ReactNode; close(): void;
}) {
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent aria-describedby={undefined} className="shuttle-view shuttle-dialog">
      <header className="panelhead"><DialogTitle>{title}</DialogTitle></header>
      <div className="padded">{children}</div>
      {footer && <footer className="actions">{footer}</footer>}
    </DialogContent>
  </Dialog>;
}
