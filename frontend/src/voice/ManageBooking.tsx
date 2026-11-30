import { useEffect, useId, useRef, useState } from 'react';
import { clinicNow, formatDate } from '../dates';
import { ErrorBox, Loading, Modal, Status } from '../ui';
import type { BookingManagementApi } from './bookingManagementApi';
import './manage-booking.css';

type ManagedVisit = Awaited<ReturnType<BookingManagementApi['lookup']>>;
type ManagementReview = Awaited<ReturnType<BookingManagementApi['propose']>>;
type Change = Parameters<BookingManagementApi['propose']>[1];
type RequestKind = 'lookup' | 'propose' | 'confirm';
type Screen = { name: 'lookup' | 'refresh' }
  | { name: 'visit' | 'move'; visit: ManagedVisit; notice?: string }
  | { name: 'review'; review: ManagementReview; retry: boolean };

const managementCode = /^[a-f0-9]{32}$/i;

function statusOf(error: unknown) {
  return error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : 0;
}

function requiresLookup(error: unknown) {
  const status = statusOf(error);
  return status >= 400 && status < 500 && ![408, 425, 429].includes(status);
}

function discardReview(api: BookingManagementApi, review: ManagementReview) {
  void api.discard(review).catch(() => undefined);
}

function VisitDetails({ visit, doctorName }: { visit: ManagedVisit; doctorName: (id: string) => string }) {
  return <div className="manage-booking__visit">
    <div>
      <strong>{doctorName(visit.doctorId) || 'Doctor not listed'}</strong>
      <time dateTime={`${visit.date}T${visit.time}+05:30`}>{formatDate(visit.date)} · {visit.time} IST</time>
    </div>
    <Status value={visit.status} />
  </div>;
}

function MoveForm({ visit, api, busy, onBack, onReview }: {
  visit: ManagedVisit;
  api: BookingManagementApi;
  busy: boolean;
  onBack: () => void;
  onReview: (change: Change) => void;
}) {
  const today = clinicNow().date;
  const [date, setDate] = useState(() => visit.date < today ? today : visit.date);
  const [time, setTime] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; slots: string[] } | { key: string; error: true }>();
  const id = useId();
  const canCheck = !!date && date >= today;
  const key = `${date}/${attempt}`;
  const current = result?.key === key ? result : undefined;
  const slots = canCheck && current && 'slots' in current ? current.slots : [];

  useEffect(() => {
    if (!canCheck) return;
    const controller = new AbortController();
    void api.availability(visit.doctorId, date, controller.signal).then(
      (times) => {
        if (!controller.signal.aborted) setResult({ key, slots: [...new Set(times)].filter((slot) => date !== visit.date || slot !== visit.time).sort() });
      },
      () => { if (!controller.signal.aborted) setResult({ key, error: true }); },
    );
    return () => controller.abort();
  }, [api, canCheck, date, key, visit.date, visit.doctorId, visit.time]);

  return <form className="manage-booking__stack" onSubmit={(event) => {
    event.preventDefault();
    if (!busy && slots.includes(time)) onReview({ kind: 'move', date, time });
  }}>
    <p className="field-hint">Choose an available time with the same doctor.</p>
    <label className="field">New date<input type="date" value={date} min={today} required disabled={busy} onChange={(event) => {
      setDate(event.target.value);
      setTime('');
      setResult(undefined);
    }} /></label>
    {canCheck ? current ? 'error' in current ? <ErrorBox message="Could not check availability." retry={() => setAttempt((value) => value + 1)} />
      : slots.length ? <fieldset className="slot-fieldset" disabled={busy}>
        <legend>Available times <small>(IST)</small></legend>
        <div className="slot-grid">
          {slots.map((slot) => <label className="slot-option" key={slot}>
            <input type="radio" name={`${id}-time`} value={slot} checked={time === slot} onChange={() => setTime(slot)} />
            <span>{slot}</span>
          </label>)}
        </div>
      </fieldset> : <p className="field-hint" role="status">No other times on this date. Try another day.</p>
      : <Loading>Checking available times…</Loading> : null}
    <div className="manage-booking__actions">
      <button className="btn btn-secondary" type="button" disabled={busy} onClick={onBack}>Back</button>
      <button className="btn btn-primary" type="submit" disabled={busy || !slots.includes(time)}>Review new time</button>
    </div>
  </form>;
}

export function ManageBooking({ initialCode, doctorName, api, onClose }: {
  initialCode?: string;
  doctorName: (id: string) => string;
  api: BookingManagementApi;
  onClose: () => void;
}) {
  const [code, setCode] = useState(() => initialCode?.trim() ?? '');
  const [screen, setScreen] = useState<Screen>({ name: 'lookup' });
  const [pending, setPending] = useState<RequestKind | null>(null);
  const [problem, setProblem] = useState('');
  const active = useRef<{ kind: RequestKind; controller: AbortController } | null>(null);
  const unsubmitted = useRef<{ api: BookingManagementApi; review: ManagementReview } | null>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const codeId = useId();
  const retrying = screen.name === 'review' && screen.retry;

  function discardUnsubmitted() {
    const staged = unsubmitted.current;
    unsubmitted.current = null;
    if (staged) discardReview(staged.api, staged.review);
  }

  useEffect(() => () => {
    active.current?.controller.abort();
    active.current = null;
    discardUnsubmitted();
  }, []);

  useEffect(() => { stepHeading.current?.focus({ preventScroll: true }); }, [screen.name, retrying]);

  function begin(kind: RequestKind) {
    if (active.current) return null;
    const controller = new AbortController();
    active.current = { kind, controller };
    setProblem('');
    setPending(kind);
    return controller;
  }

  function finish(controller: AbortController) {
    if (active.current?.controller !== controller) return;
    active.current = null;
    setPending(null);
  }

  async function lookup(refresh = false) {
    const normalized = code.trim().toLowerCase();
    if (!managementCode.test(normalized)) {
      setProblem('Enter the 32-character code from your demo booking (digits and letters A–F).');
      return;
    }
    const controller = begin('lookup');
    if (!controller) return;
    try {
      const visit = await api.lookup(normalized, controller.signal);
      if (!controller.signal.aborted) setScreen({ name: 'visit', visit, notice: refresh ? 'Showing the current booking.' : undefined });
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = statusOf(error);
      setProblem(status === 404 || status === 410 ? 'No booking for that code was found in this browser.'
        : status === 401 || status === 403 ? 'This booking isn’t available in this browser session.'
          : 'Could not check the booking. Try again.');
    } finally {
      finish(controller);
    }
  }

  async function propose(change: Change) {
    const controller = begin('propose');
    if (!controller) return;
    let refresh = false;
    try {
      const review = await api.propose(code.trim().toLowerCase(), change, controller.signal);
      if (controller.signal.aborted) {
        discardReview(api, review);
        return;
      }
      unsubmitted.current = { api, review };
      setScreen({ name: 'review', review, retry: false });
    } catch (error) {
      if (controller.signal.aborted) return;
      refresh = requiresLookup(error);
      if (refresh) setScreen({ name: 'refresh' });
      else setProblem('Could not prepare the review. No change was submitted. Try again.');
    } finally {
      finish(controller);
    }
    if (refresh) void lookup(true);
  }

  async function confirm(review: ManagementReview) {
    const controller = begin('confirm');
    if (!controller) return;
    unsubmitted.current = null;
    let refresh = false;
    try {
      const visit = await api.confirm(review, controller.signal);
      if (!controller.signal.aborted) setScreen({ name: 'visit', visit, notice: visit.status === 'cancelled' ? 'Demo booking cancelled.' : 'Demo booking changed.' });
    } catch (error) {
      if (controller.signal.aborted) return;
      refresh = requiresLookup(error);
      if (refresh) setScreen({ name: 'refresh' });
      else {
        setScreen({ name: 'review', review, retry: true });
        setProblem('The save couldn’t be verified. Retry this same confirmation, or reopen the dialog with your code to check the booking.');
      }
    } finally {
      finish(controller);
    }
    if (refresh) void lookup(true);
  }

  function dismiss() {
    if (active.current?.kind === 'confirm') return;
    active.current?.controller.abort();
    active.current = null;
    discardUnsubmitted();
    onClose();
  }

  return <Modal title="Manage demo booking" locked={pending === 'confirm'} onDismiss={dismiss}>
    {(descriptionId) => <>
      <p id={descriptionId} className="dialog-copy">Fictional bookings only. Use the booking code in the same browser where you booked.</p>
      <div className="manage-booking__body">
        {screen.name === 'lookup' ? <form className="manage-booking__stack" method="post" autoComplete="off" onSubmit={(event) => {
          event.preventDefault();
          void lookup();
        }}>
          <div className="field">
            <label htmlFor={codeId}>Booking code</label>
            <input id={codeId} type="password" value={code} onChange={(event) => { setCode(event.target.value); setProblem(''); }}
              aria-describedby={`${codeId}-hint`} autoComplete="off" autoCapitalize="none" spellCheck={false} required disabled={pending === 'lookup'} />
            <small id={`${codeId}-hint`}>32 characters from the booking receipt. Keep this code private.</small>
          </div>
          <div className="manage-booking__actions"><button className="btn btn-primary" type="submit" disabled={pending === 'lookup'}>Find booking</button></div>
        </form> : null}
        {screen.name === 'refresh' ? <>
          <h3 ref={stepHeading} tabIndex={-1}>Check the booking</h3>
          <p>The previous review is no longer usable. Check the current booking before making another change.</p>
          {!pending ? <div className="manage-booking__actions">
            <button className="btn btn-primary" type="button" onClick={() => void lookup(true)}>Check current booking</button>
          </div> : null}
        </> : null}
        {screen.name === 'visit' ? <>
          <h3 ref={stepHeading} tabIndex={-1}>Current booking</h3>
          {screen.notice ? <p role="status">{screen.notice}</p> : null}
          <VisitDetails visit={screen.visit} doctorName={doctorName} />
          {screen.visit.status === 'booked' ? <div className="manage-booking__actions">
            <button className="btn btn-secondary" type="button" disabled={!!pending} onClick={() => void propose({ kind: 'cancel' })}>Cancel booking</button>
            <button className="btn btn-primary" type="button" disabled={!!pending} onClick={() => {
              setProblem('');
              setScreen({ name: 'move', visit: screen.visit });
            }}>Reschedule</button>
          </div> : <p>No more changes can be made to this cancelled booking.</p>}
        </> : null}
        {screen.name === 'move' ? <>
          <h3 ref={stepHeading} tabIndex={-1}>Pick a new time</h3>
          <MoveForm visit={screen.visit} api={api} busy={!!pending} onReview={(change) => void propose(change)} onBack={() => {
            setProblem('');
            setScreen({ name: 'visit', visit: screen.visit });
          }} />
        </> : null}
        {screen.name === 'review' ? <>
          <h3 ref={stepHeading} tabIndex={-1}>{screen.review.after.status === 'cancelled' ? 'Review cancellation' : 'Review new time'}</h3>
          <dl className="manage-booking__compare">
            <div><dt>Before</dt><dd><VisitDetails visit={screen.review.before} doctorName={doctorName} /></dd></div>
            <div><dt>After</dt><dd><VisitDetails visit={screen.review.after} doctorName={doctorName} /></dd></div>
          </dl>
          {!screen.retry && !pending ? <p>Review the details. The booking changes only after you confirm.</p> : null}
          <div className="manage-booking__actions">
            {!screen.retry ? <button className="btn btn-secondary" type="button" disabled={!!pending} onClick={() => {
              discardUnsubmitted();
              setScreen({ name: 'visit', visit: screen.review.before });
            }}>Keep booking</button> : null}
            <button className={screen.review.after.status === 'cancelled' ? 'btn btn-danger' : 'btn btn-primary'} type="button" disabled={!!pending} onClick={() => void confirm(screen.review)}>
              {screen.retry ? 'Retry confirmation' : screen.review.after.status === 'cancelled' ? 'Confirm cancellation' : 'Confirm new time'}
            </button>
          </div>
        </> : null}
        {pending ? <Loading>{pending === 'confirm' ? 'Waiting for the server to verify the save. Keep this dialog open.'
          : pending === 'propose' ? 'Preparing the review…' : 'Checking the booking…'}</Loading> : null}
        {problem ? <ErrorBox message={problem} /> : null}
      </div>
    </>}
  </Modal>;
}
