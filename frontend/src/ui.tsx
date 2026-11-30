import { ArrowRight, CircleAlert, LoaderCircle, X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { humanize } from './dates';

export function BrandMark() {
  return <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M6 23V13m20 10V13M6 17c5-7 15-7 20 0M3 21h26" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    <path d="M11 14v7m5-8v8m5-7v7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>;
}

export function PageHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <header className="page-heading">
      <div>
        <h1 tabIndex={-1}>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {action}
    </header>
  );
}

export function PanelHeader({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <div className="panel-heading">
      <div>
        <h2>{title}</h2>
        {description ? <p>{description}</p> : null}
      </div>
      {children}
    </div>
  );
}

export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return <a className="text-link" href={href}>{children}<ArrowRight size={15} aria-hidden="true" /></a>;
}

export function EmptyState({ icon: Icon, title, text, children }: { icon: LucideIcon; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon size={21} aria-hidden="true" /></span>
      <p><strong>{title}</strong><span>{text}</span></p>
      {children}
    </div>
  );
}

export function Loading({ children }: { children: ReactNode }) {
  return <div className="loading" role="status"><LoaderCircle size={17} aria-hidden="true" />{children}</div>;
}

export function ErrorBox({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="error-box">
      <p role="alert"><CircleAlert size={17} aria-hidden="true" /><span>{message}</span></p>
      {retry ? <button className="btn btn-secondary btn-small" type="button" onClick={retry}>Try again</button> : null}
    </div>
  );
}

export function Status({ value }: { value: string }) {
  const normalized = value?.toLowerCase() || '';
  const tone = ['booked', 'completed', 'resolved', 'success'].includes(normalized) ? 'positive'
    : ['pending', 'needs_callback', 'callback_requested'].includes(normalized) ? 'pending'
    : ['failed', 'error'].includes(normalized) ? 'negative' : 'neutral';

  return <span className={`status status-${tone}`}><span aria-hidden="true" />{humanize(value)}</span>;
}

export function Modal({ title, locked, onDismiss, children }: {
  title: string;
  locked: boolean;
  onDismiss: () => void;
  children: (descriptionId: string) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    heading.current?.focus();
    return () => { element?.close(); };
  }, []);

  return (
    <dialog ref={dialog} className="product-dialog" aria-labelledby={titleId} aria-describedby={descriptionId} onCancel={(event) => {
      event.preventDefault();
      if (!locked) onDismiss();
    }}>
      <div className="dialog-heading">
        <h2 ref={heading} id={titleId} tabIndex={-1}>{title}</h2>
        <button type="button" className="icon-button" aria-label="Close dialog" disabled={locked} onClick={onDismiss}><X size={20} aria-hidden="true" /></button>
      </div>
      {children(descriptionId)}
    </dialog>
  );
}
