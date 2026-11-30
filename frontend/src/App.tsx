import { AudioLines, Building2, CalendarDays, ChevronRight, FlaskConical, LayoutDashboard, MapPin, Phone, PhoneOutgoing, Plus, Settings } from 'lucide-react';
import { Component, lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { errorMessage, getOverview, startSession } from './api';
import type { Appointment, Callback, Overview } from './api';
import { Appointments } from './appointments';
import { clinicNow } from './dates';
import { Callbacks, CallHistory, ClinicSettings, Dashboard } from './pages';
import { ErrorBox, Loading, PageHeader } from './ui';

const VoiceDemo = lazy(() => import('./voice/VoiceDemo').then(({ VoiceDemo }) => ({ default: VoiceDemo })));

const routes = [
  { hash: '#dashboard', label: 'Dashboard', icon: LayoutDashboard, description: 'A working view of your clinic’s front desk.' },
  { hash: '#appointments', label: 'Appointments', icon: CalendarDays, description: 'View the schedule, find an open slot, or update a booking.' },
  { hash: '#calls', label: 'Call History', icon: Phone, description: 'Review calls handled by the AI receptionist and see how they ended.' },
  { hash: '#callbacks', label: 'Callbacks', icon: PhoneOutgoing, description: 'Follow up on requests the assistant handed back to the front desk.' },
  { hash: '#settings', label: 'Clinic Settings', icon: Settings, description: 'Read-only clinic information used by the AI receptionist.' },
  { hash: '#demo', label: 'Voice Demo', icon: AudioLines, description: 'Try the AI receptionist in a simulated call.' },
] as const;

type Route = typeof routes[number];
type LoadState<Data> = { status: 'loading' } | { status: 'ready'; data: Data } | { status: 'error'; message: string };

function subscribeToHash(notify: () => void) {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
}

function getHash() {
  return window.location.hash.toLowerCase();
}

function BrandMark() {
  return <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M6 23V13m20 10V13M6 17c5-7 15-7 20 0M3 21h26" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    <path d="M11 14v7m5-8v8m5-7v7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>;
}

function Navigation({ route }: { route: Route }) {
  return (
    <aside className="sidebar">
      <a href="#dashboard" className="brand" aria-label="medicall dashboard">
        <span className="brand-mark"><BrandMark /></span>
        <span>medicall<span className="brand-subtitle">Clinic front desk</span></span>
      </a>
      <nav className="primary-nav" aria-label="Main navigation">
        {routes.map(({ hash, label, icon: Icon }) => (
          <a key={hash} className={hash === '#demo' ? 'voice-nav-link' : undefined} href={hash} aria-current={route.hash === hash ? 'page' : undefined}>
            <Icon size={18} strokeWidth={1.75} aria-hidden="true" /><span>{label}</span>
            {hash === '#demo' ? <ChevronRight className="nav-arrow" size={15} aria-hidden="true" /> : null}
          </a>
        ))}
      </nav>
      <div className="clinic-context">
        <span className="clinic-mark"><Building2 size={18} aria-hidden="true" /></span>
        <span><strong>Marina Dental Studio</strong><small>Chennai, India</small></span>
      </div>
    </aside>
  );
}

class VoiceErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <ErrorBox message="The voice demo could not load. Reload the page to try again." retry={() => window.location.reload()} /> : this.props.children;
  }
}

function Workspace({ route, openBooking }: { route: Route; openBooking: boolean }) {
  const [state, setState] = useState<LoadState<Overview>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(clinicNow);

  useEffect(() => {
    const controller = new AbortController();
    getOverview(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState({ status: 'ready', data }); },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', message: errorMessage(error, 'Could not load clinic data. Check your connection and try again.') });
      },
    );
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const updated = clinicNow();
      setNow((current) => current.date === updated.date && current.time === updated.time ? current : updated);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  function saveAppointment(appointment: Appointment) {
    setState((current) => {
      if (current.status !== 'ready') return current;
      const appointments = current.data.appointments;
      const next = appointments.some((item) => item.id === appointment.id)
        ? appointments.map((item) => item.id === appointment.id ? appointment : item)
        : [...appointments, appointment];
      return { status: 'ready', data: { ...current.data, appointments: next } };
    });
  }

  function saveCallback(callback: Callback) {
    setState((current) => current.status !== 'ready' ? current : {
      status: 'ready',
      data: { ...current.data, callbacks: current.data.callbacks.map((item) => item.id === callback.id ? callback : item) },
    });
  }

  if (state.status === 'loading') return <><PageHeader title={route.label} description={route.description} /><Loading>Loading clinic data…</Loading></>;
  if (state.status === 'error') return <><PageHeader title={route.label} description={route.description} /><ErrorBox message={state.message} retry={() => {
    setState({ status: 'loading' });
    setAttempt((current) => current + 1);
  }} /></>;

  const data = state.data;
  switch (route.hash) {
    case '#appointments':
      return <Appointments doctors={data.doctors} appointments={data.appointments} today={now.date} openBooking={openBooking} onChange={saveAppointment} />;
    case '#calls':
      return <><PageHeader title={route.label} description={route.description} /><CallHistory calls={data.calls} callbacks={data.callbacks} /></>;
    case '#callbacks':
      return <><PageHeader title={route.label} description={route.description} /><Callbacks callbacks={data.callbacks} onChange={saveCallback} /></>;
    case '#settings':
      return <><PageHeader title={route.label} description={route.description} /><ClinicSettings clinic={data.clinic} doctors={data.doctors} /></>;
    default:
      return <><PageHeader title="Dashboard" description={`Here’s what’s happening at ${data.clinic.name}.`} action={
        <a className="btn btn-primary" href="#appointments/new"><Plus size={18} aria-hidden="true" />New appointment</a>
      } /><Dashboard overview={data} date={now.date} time={now.time} /></>;
  }
}

export default function App() {
  const hash = useSyncExternalStore(subscribeToHash, getHash);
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
      <div className="app-body">
        <div className="workspace-bar">
          <div className="workspace-path"><span>Front desk</span><ChevronRight size={14} aria-hidden="true" /><strong>{route.label}</strong></div>
          <span className="workspace-location"><MapPin size={15} aria-hidden="true" />Chennai, India</span>
        </div>
        <main id="main-content" ref={main} tabIndex={-1} className="page-content">
          <div className="demo-notice" role="note" aria-label="Fictional demo notice">
            <FlaskConical size={20} aria-hidden="true" />
            <p><strong>Fictional demo.</strong> Use synthetic information only. The AI can make mistakes and does not provide medical advice.</p>
          </div>
          {session.status === 'loading' ? <><PageHeader title={route.label} description={route.description} /><Loading>Starting your demo session…</Loading></>
            : session.status === 'error' ? <><PageHeader title={route.label} description={route.description} /><ErrorBox message={session.message} retry={() => {
              setSession({ status: 'loading' });
              setAttempt((current) => current + 1);
            }} /></>
              : route.hash === '#demo' ? <><PageHeader title={route.label} description={route.description} /><VoiceErrorBoundary><Suspense fallback={<Loading>Loading the voice demo…</Loading>}><VoiceDemo /></Suspense></VoiceErrorBoundary></>
                : <Workspace route={route} openBooking={openBooking} />}
        </main>
      </div>
    </div>
  );
}
