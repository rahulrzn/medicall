import { Phone } from 'lucide-react';
import { Component, lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { errorMessage, startSession } from './api';
import { BrandMark, ErrorBox, Loading, PageHeader } from './ui';
import { Workspace } from './Workspace';
import type { LoadState } from './Workspace';

const LocalVoice = lazy(() => import('./voice/LocalVoice'));
const StaffPreview = lazy(() => import('./StaffPreview'));

const routes = [
  { hash: '#dashboard', label: 'Dashboard', description: 'The clinic daybook for appointments, calls, and follow-ups.' },
  { hash: '#appointments', label: 'Appointments', description: 'Review the clinic schedule and manage bookings.' },
  { hash: '#calls', label: 'Call History', description: 'Review what callers needed and how the receptionist responded.' },
  { hash: '#callbacks', label: 'Callbacks', description: 'Follow up on requests handed back to the front desk.' },
  { hash: '#settings', label: 'Clinic Settings', description: 'Read-only clinic information used by the receptionist.' },
  { hash: '#voice', label: 'Voice receptionist', description: 'Ask about the clinic, find an opening, or review a booking using local AI.' },
] as const;

type Route = typeof routes[number];

function subscribeToHash(notify: () => void) {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
}

function getHash() {
  return window.location.hash.toLowerCase();
}

function Navigation({ route }: { route: Route }) {
  return (
    <header className="masthead">
      <div className="workspace-frame masthead-top">
        <a href="#dashboard" className="brand" aria-label="medicall dashboard"><BrandMark />medicall</a>
        <p className="clinic-context"><span>Marina Dental Studio</span><span>Chennai, India</span></p>
        <div className="masthead-tools">
          <span className="workspace-mode">Demo workspace</span>
          <a className="voice-nav-link" href="#voice" aria-current={route.hash === '#voice' ? 'page' : undefined}>
            <Phone size={15} strokeWidth={1.65} aria-hidden="true" />Voice receptionist
          </a>
        </div>
      </div>
      <div className="masthead-rule">
        <nav className="workspace-frame primary-nav" aria-label="Main navigation">
          {routes.filter(({ hash }) => hash !== '#voice').map(({ hash, label }) => (
            <a key={hash} href={hash} aria-current={route.hash === hash ? 'page' : undefined}>{label}</a>
          ))}
        </nav>
      </div>
    </header>
  );
}

class VoiceErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <ErrorBox message="The voice receptionist could not load. Reload the page to try again." retry={() => window.location.reload()} /> : this.props.children;
  }
}

function DemoApp({ hash }: { hash: string }) {
  const openBooking = hash === '#appointments/new';
  const route = routes.find((item) => item.hash === (openBooking ? '#appointments' : hash)) ?? routes[0];
  const main = useRef<HTMLElement>(null);
  const previousRoute = useRef(route.hash);
  const [session, setSession] = useState<LoadState<null>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    startSession().then(
      () => { if (active) setSession({ status: 'ready', data: null }); },
      (error: unknown) => { if (active) setSession({ status: 'error', message: errorMessage(error, 'Could not start the demo session. Check your connection and try again.') }); },
    );
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    document.title = `${route.label} · medicall`;
    if (previousRoute.current !== route.hash) {
      previousRoute.current = route.hash;
      window.scrollTo(0, 0);
      main.current?.querySelector('h1')?.focus({ preventScroll: true });
    }
  }, [route]);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => { event.preventDefault(); main.current?.focus(); }}>Skip to main content</a>
      <Navigation route={route} />
      <main id="main-content" ref={main} tabIndex={-1} className="workspace-frame page-content">
          {session.status === 'loading' ? <><PageHeader title={route.label} description={route.description} /><Loading>Starting your demo session…</Loading></>
            : session.status === 'error' ? <><PageHeader title={route.label} description={route.description} /><ErrorBox message={session.message} retry={() => {
              setSession({ status: 'loading' });
              setAttempt((current) => current + 1);
            }} /></>
              : route.hash === '#voice' ? <><PageHeader title={route.label} description={route.description} /><VoiceErrorBoundary><Suspense fallback={<Loading>Loading the voice receptionist…</Loading>}><LocalVoice /></Suspense></VoiceErrorBoundary></>
                : <Workspace route={route} openBooking={openBooking} />}
      </main>
      <footer className="workspace-frame workspace-footer">
        <p role="note" aria-label="Fictional demo notice"><strong>Fictional demo.</strong> Use synthetic information only. The receptionist can make mistakes and does not provide medical advice.</p>
        <span>Clinic time · IST</span>
      </footer>
    </div>
  );
}

export default function App() {
  const hash = useSyncExternalStore(subscribeToHash, getHash);
  if (hash === '#staff' || hash.startsWith('#staff/')) {
    return <Suspense fallback={<main className="workspace-frame"><PageHeader title="Staff preview" /><Loading>Loading the staff preview…</Loading></main>}>
      <StaffPreview hash={hash} />
    </Suspense>;
  }
  return <DemoApp hash={hash} />;
}
