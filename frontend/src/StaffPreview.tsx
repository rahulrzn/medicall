import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, createStaffWorkspace, getStaffSession, signInStaff, signOutStaff } from './api';
import type { Staff, StaffWorkspace } from './api';
import { BrandMark, ErrorBox, Loading, PageHeader } from './ui';
import { Workspace } from './Workspace';

const routes = [
  { href: '#staff', hash: '#dashboard', label: 'Dashboard', description: 'The fictional clinic daybook for appointments and follow-up.' },
  { href: '#staff/appointments', hash: '#appointments', label: 'Appointments', description: 'Review the clinic schedule and manage bookings.' },
  { href: '#staff/callbacks', hash: '#callbacks', label: 'Callbacks', description: 'Manage requests for follow-up in this preview workspace.' },
  { href: '#staff/calls', hash: '#calls', label: 'Call History', description: 'Review calls recorded in this preview workspace.' },
  { href: '#staff/settings', hash: '#settings', label: 'Clinic Settings', description: 'Read-only clinic settings managed by the workspace operator.' },
] as const;

type SessionState =
  | { status: 'loading' | 'disabled' | 'session-error' | 'signing-out' | 'logout-error' }
  | { status: 'signed-out'; message?: string; pending?: boolean }
  | { status: 'ready'; scope: StaffWorkspace };

function statusOf(error: unknown) {
  return error instanceof ApiError ? error.status : undefined;
}

export default function StaffPreview({ hash }: { hash: string }) {
  const [session, setSession] = useState<SessionState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const scope = useRef<StaffWorkspace | null>(null);
  const action = useRef<AbortController | null>(null);
  const main = useRef<HTMLElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const openBooking = hash === '#staff/appointments/new';
  const route = routes.find(({ href }) => href === (openBooking ? '#staff/appointments' : hash)) ?? routes[0];
  const workspace = session.status === 'ready' ? session.scope : null;
  const title = workspace ? route.label : 'Staff preview';

  const enter = useCallback((staff: Staff) => {
    scope.current?.close();
    const next = createStaffWorkspace(staff, (disabled) => {
      if (scope.current !== next) return;
      scope.current = null;
      setSession(disabled ? { status: 'disabled' } : {
        status: 'signed-out', message: 'Your staff session ended. Sign in again to continue.',
      });
    });
    scope.current = next;
    setSession({ status: 'ready', scope: next });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void getStaffSession(controller.signal).then(
      ({ staff }) => { if (!controller.signal.aborted) enter(staff); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const status = statusOf(error);
        setSession({ status: status === 404 ? 'disabled' : status === 401 ? 'signed-out' : 'session-error' });
      },
    );
    return () => {
      controller.abort();
      action.current?.abort();
      action.current = null;
      scope.current?.close();
      scope.current = null;
    };
  }, [attempt, enter]);

  useEffect(() => {
    if (!workspace) return;
    const controller = new AbortController();
    let checking = false;
    async function check() {
      if (checking) return;
      checking = true;
      await workspace?.checkSession(controller.signal).catch(() => undefined);
      checking = false;
    }
    const timer = window.setInterval(() => void check(), 30_000);
    window.addEventListener('focus', check);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [workspace]);

  useEffect(() => {
    document.title = `${title === 'Staff preview' ? title : `${title} · Staff preview`} · medicall`;
    window.scrollTo(0, 0);
    main.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [title, session.status]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action.current || !passwordInput.current) return;
    const fields = new FormData(event.currentTarget);
    const username = String(fields.get('username') ?? '').trim();
    if (!username) {
      setSession({ status: 'signed-out', message: 'Enter your preview username.' });
      return;
    }
    const controller = new AbortController();
    action.current = controller;
    const credential = passwordInput.current.value;
    passwordInput.current.value = '';
    setSession({ status: 'signed-out', pending: true });
    try {
      const { staff } = await signInStaff(username, credential, controller.signal);
      if (!controller.signal.aborted) enter(staff);
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = statusOf(error);
      setSession(status === 404 ? { status: 'disabled' } : {
        status: 'signed-out', message: status === 401 ? 'Username or password is incorrect.' : 'Could not sign in. Try again.',
      });
      requestAnimationFrame(() => passwordInput.current?.focus());
    } finally {
      if (action.current === controller) action.current = null;
    }
  }

  async function signOut() {
    if (action.current) return;
    scope.current?.close();
    scope.current = null;
    setSession({ status: 'signing-out' });
    const controller = new AbortController();
    action.current = controller;
    try {
      const { signedOut } = await signOutStaff(controller.signal);
      if (signedOut !== true) throw new Error('Unexpected sign-out response.');
      if (!controller.signal.aborted) setSession({ status: 'signed-out' });
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = statusOf(error);
      setSession({ status: status === 401 ? 'signed-out' : status === 404 ? 'disabled' : 'logout-error' });
    } finally {
      if (action.current === controller) action.current = null;
    }
  }

  const staff = workspace?.staff;
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => { event.preventDefault(); main.current?.focus(); }}>Skip to main content</a>
      <header className="masthead">
        <div className="workspace-frame masthead-top">
          <a href="#staff" className="brand" aria-label="medicall staff preview"><BrandMark />medicall</a>
          <p className="clinic-context">
            <span>Staff preview</span>
            <span>{staff ? `${staff.username} · ${staff.role === 'admin' ? 'Admin' : 'Staff'}` : 'Fictional workspace'}</span>
          </p>
          <div className="masthead-tools">
            {staff ? <button className="btn btn-secondary" type="button" onClick={() => void signOut()}>Sign out</button>
              : session.status !== 'signing-out' && session.status !== 'logout-error' ? <a className="btn btn-quiet" href="#dashboard">Back to demo</a> : null}
          </div>
        </div>
        {staff ? <div className="masthead-rule">
          <nav className="workspace-frame primary-nav" aria-label="Staff navigation">
            {routes.filter((item) => item.hash !== '#calls' || staff.role === 'admin').map((item) => (
              <a key={item.href} href={item.href} aria-current={item === route ? 'page' : undefined}>{item.label}</a>
            ))}
          </nav>
        </div> : null}
      </header>
      <main id="main-content" ref={main} tabIndex={-1} className="workspace-frame page-content">
        <p role="note" className="staff-notice"><strong>Fictional data only.</strong> Do not enter real patient information.</p>
        {workspace ? <Workspace route={route} openBooking={openBooking} staff={workspace} /> : <>
          <PageHeader title="Staff preview" description="Sign in to the separate, fictional front desk workspace." />
          {session.status === 'loading' ? <Loading>Checking for a staff session…</Loading> : null}
          {session.status === 'disabled' ? <p>The staff preview is not enabled here.</p> : null}
          {session.status === 'session-error' ? <ErrorBox message="Could not check the staff session. Try again." retry={() => {
            setSession({ status: 'loading' });
            setAttempt((current) => current + 1);
          }} /> : null}
          {session.status === 'signed-out' ? <form className="panel staff-form staff-sign-in" onSubmit={(event) => void signIn(event)}>
            {session.message ? <ErrorBox message={session.message} /> : null}
            <label className="field">Username<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required disabled={session.pending} /></label>
            <label className="field">Password<input ref={passwordInput} name="password" type="password" autoComplete="current-password" required disabled={session.pending} /></label>
            <button type="submit" className="btn btn-primary" disabled={session.pending}>{session.pending ? 'Signing in…' : 'Sign in'}</button>
          </form> : null}
          {session.status === 'signing-out' ? <Loading>Signing out…</Loading> : null}
          {session.status === 'logout-error' ? <ErrorBox message="Could not confirm sign-out. Your records are hidden. Try signing out again." retry={() => void signOut()} /> : null}
        </>}
      </main>
      <footer className="workspace-frame workspace-footer"><span>Staff preview</span><span>Clinic time · IST</span></footer>
    </div>
  );
}
