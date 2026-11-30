import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, demoApi, errorMessage } from './api';
import type { Appointment, Call, Callback, StaffWorkspace, WorkspaceOverview } from './api';
import { Appointments } from './appointments';
import { clinicNow } from './dates';
import { Callbacks, CallHistory, ClinicSettings, Dashboard } from './pages';
import { ErrorBox, Loading, PageHeader } from './ui';

export type LoadState<Data> = { status: 'loading' } | { status: 'ready'; data: Data } | { status: 'error'; message: string };
export type WorkspaceRoute = { hash: string; label: string; description: string };

const callAccessMessage = 'Only preview admins can view call history.';

function StaffCallHistory({ staff, callbacks }: { staff: StaffWorkspace; callbacks: Callback[] }) {
  const [state, setState] = useState<LoadState<Call[]> | { status: 'forbidden' }>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (staff.staff.role !== 'admin') return;
    let active: AbortController | undefined;
    function refresh() {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      void staff.getCalls(controller.signal).then(
        ({ calls }) => { if (!controller.signal.aborted) setState({ status: 'ready', data: calls }); },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setState(error instanceof ApiError && error.status === 403 ? { status: 'forbidden' } : {
            status: 'error', message: 'Could not load the staff call history. Try again.',
          });
        },
      );
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      active?.abort();
    };
  }, [staff, attempt]);

  if (staff.staff.role !== 'admin' || state.status === 'forbidden') return <ErrorBox message={callAccessMessage} />;
  if (state.status === 'loading') return <Loading>Loading call history…</Loading>;
  if (state.status === 'error') return <ErrorBox message={state.message} retry={() => {
    setState({ status: 'loading' });
    setAttempt((current) => current + 1);
  }} />;
  return <CallHistory calls={state.data} callbacks={callbacks} staffPreview />;
}

export function Workspace({ route, openBooking, staff }: { route: WorkspaceRoute; openBooking: boolean; staff?: StaffWorkspace }) {
  const api = staff ? staff.api : demoApi;
  const [state, setState] = useState<LoadState<WorkspaceOverview>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [now, setNow] = useState(clinicNow);
  const mutationRevision = useRef(0);

  useEffect(() => {
    let active: AbortController | undefined;
    function refresh() {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      const revision = mutationRevision.current;
      const isCurrent = () => !controller.signal.aborted && revision === mutationRevision.current;
      void api.getOverview(controller.signal).then(
        (data) => {
          if (!isCurrent()) return;
          setRefreshFailed(false);
          setState({ status: 'ready', data });
        },
        (error: unknown) => {
          if (!isCurrent()) return;
          setRefreshFailed(true);
          setState((current) => current.status === 'ready' ? current : {
            status: 'error', message: errorMessage(error, 'Could not load clinic data. Check your connection and try again.'),
          });
        },
      );
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      active?.abort();
    };
  }, [api, attempt, route.hash]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const updated = clinicNow();
      setNow((current) => current.date === updated.date && current.time === updated.time ? current : updated);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  function saveAppointment(appointment: Appointment) {
    mutationRevision.current += 1;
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
    mutationRevision.current += 1;
    setState((current) => {
      if (current.status !== 'ready') return current;
      const callbacks = current.data.callbacks;
      const next = callbacks.some((item) => item.id === callback.id)
        ? callbacks.map((item) => item.id === callback.id ? callback : item)
        : [...callbacks, callback];
      return { status: 'ready', data: { ...current.data, callbacks: next } };
    });
  }

  if (state.status === 'loading') return <><PageHeader title={route.label} description={route.description} /><Loading>Loading clinic data…</Loading></>;
  if (state.status === 'error') return <><PageHeader title={route.label} description={route.description} /><ErrorBox message={state.message} retry={() => {
    setState({ status: 'loading' });
    setAttempt((current) => current + 1);
  }} /></>;

  const data = state.data;
  let content: ReactNode;
  switch (route.hash) {
    case '#appointments':
      content = <Appointments api={api} doctors={data.doctors} appointments={data.appointments} today={now.date} openBooking={openBooking} onChange={saveAppointment} onRefresh={() => setAttempt((current) => current + 1)} />;
      break;
    case '#calls':
      content = <><PageHeader title={route.label} description={route.description} />{staff
        ? <StaffCallHistory staff={staff} callbacks={data.callbacks} />
        : <CallHistory calls={data.calls ?? []} callbacks={data.callbacks} />}</>;
      break;
    case '#callbacks':
      content = <><PageHeader title={route.label} description={route.description} /><Callbacks api={api} callbacks={data.callbacks} onChange={saveCallback} allowCreate={!!staff} /></>;
      break;
    case '#settings':
      content = <><PageHeader title={route.label} description={route.description} /><ClinicSettings clinic={data.clinic} doctors={data.doctors} staffPreview={!!staff} /></>;
      break;
    default: {
      const description = staff ? `Appointments and follow-up for ${data.clinic.name}.` : route.description;
      content = <><PageHeader title="Dashboard" description={description} action={
        <a className="btn btn-secondary" href={staff ? '#staff/appointments/new' : '#appointments/new'}><Plus size={16} aria-hidden="true" />New appointment</a>
      } /><Dashboard overview={data} date={now.date} time={now.time} staffPreview={!!staff} /></>;
    }
  }
  return <>{refreshFailed ? <ErrorBox message="Could not refresh clinic records. Showing the last loaded data." retry={() => setAttempt((current) => current + 1)} /> : null}{content}</>;
}
