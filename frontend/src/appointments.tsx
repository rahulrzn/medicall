import { CalendarDays, CheckCircle2, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, Ref } from 'react';
import { ApiError, errorMessage } from './api';
import type { Appointment, Doctor, WorkspaceApi } from './api';
import { compareAppointments, formatDate, formatMonth } from './dates';
import { EmptyState, ErrorBox, Loading, Modal, PageHeader, PanelHeader, Status } from './ui';

type SlotResult = { key: string; slots: string[]; error?: string };
type AppointmentAction = { kind: 'reschedule' | 'cancel'; appointment: Appointment };

export const demoPhone = /^00000000[0-9]{2}$/;

type AppointmentApi = Pick<WorkspaceApi, 'getAvailability' | 'createAppointment' | 'updateAppointment'>;

function BookingForm({ api, doctors, today, version, edit, doctorRef, onSaving, onSave, onDismiss, onStale }: {
  api: AppointmentApi;
  doctors: Doctor[];
  today: string;
  version: number;
  edit?: Appointment;
  doctorRef?: Ref<HTMLSelectElement>;
  onSaving?: (saving: boolean) => void;
  onSave: (appointment: Appointment) => void;
  onDismiss?: () => void;
  onStale?: () => void;
}) {
  const id = useId();
  const [doctorId, setDoctorId] = useState(edit?.doctorId ?? doctors[0]?.id ?? '');
  const [date, setDate] = useState(edit && edit.date > today ? edit.date : today);
  const [patientName, setPatientName] = useState('');
  const [phone, setPhone] = useState('');
  const [time, setTime] = useState('');
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<SlotResult>();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const doctor = doctors.find((item) => item.id === doctorId);
  const canQuery = !!doctorId && !!date && date >= today;
  const key = JSON.stringify([doctorId, date, version, retry]);
  const availability = canQuery && result?.key === key ? result : undefined;
  const slots = availability?.slots ?? [];
  const availableTime = slots.includes(time) ? time : '';

  useEffect(() => {
    if (!canQuery) return;
    const controller = new AbortController();
    api.getAvailability(doctorId, date, controller.signal).then(
      ({ slots }) => { if (!controller.signal.aborted) setResult({ key, slots: [...new Set(slots)].sort() }); },
      (failure: unknown) => {
        if (!controller.signal.aborted) setResult({ key, slots: [], error: errorMessage(failure, 'Could not load available slots. Try again.') });
      },
    );
    return () => controller.abort();
  }, [api, canQuery, doctorId, date, key]);

  function resetSelection() {
    setTime('');
    setProblem('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!availableTime || saving) return;
    const name = patientName.trim();
    if (!edit && (!name || !demoPhone.test(phone))) {
      setProblem('Enter a fictional patient name and a demo phone from 0000000000 to 0000000099.');
      return;
    }

    setProblem('');
    setSaving(true);
    onSaving?.(true);
    try {
      const { appointment } = edit
        ? await api.updateAppointment(edit, { date, time: availableTime })
        : await api.createAppointment({ doctorId, date, time: availableTime, patientName: name, phone });
      setTime('');
      setPatientName('');
      setPhone('');
      onSave(appointment);
    } catch (failure) {
      if (onStale && failure instanceof ApiError && failure.code === 'appointment_changed') {
        onStale();
        return;
      }
      setProblem(errorMessage(failure, edit ? 'Could not reschedule the appointment. Try again.' : 'Could not book the appointment. Try again.'));
      if (failure instanceof ApiError &&
          (failure.status === 409 || failure.code === 'invalid_slot' || failure.code === 'slot_unavailable')) {
        setTime('');
        setRetry((attempt) => attempt + 1);
      }
    } finally {
      setSaving(false);
      onSaving?.(false);
    }
  }

  return (
    <form className="booking-form" autoComplete="off" onSubmit={(event) => void submit(event)}>
      <div className="booking-fields">
        <div className="field">
          {edit ? <span>Doctor</span> : <label htmlFor={`${id}-doctor`}>Doctor</label>}
          {edit ? <span className="fixed-field">{doctor?.name ?? 'Doctor not listed'}</span> : <select id={`${id}-doctor`} ref={doctorRef} name="doctorId" aria-describedby={doctor ? `${id}-doctor-details` : undefined} value={doctorId} disabled={saving || !doctors.length} required onChange={(event) => {
            setDoctorId(event.target.value);
            resetSelection();
          }}>
            {!doctors.length ? <option value="">No doctors available</option> : null}
            {doctors.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>}
          {doctor ? <small id={`${id}-doctor-details`}>{doctor.specialty} · {doctor.durationMinutes} min</small> : null}
        </div>
        <label className="field">
          <span>Date</span>
          <input type="date" name="date" value={date} min={today} required disabled={saving} onChange={(event) => {
            setDate(event.target.value);
            resetSelection();
          }} />
        </label>
        <fieldset className="slot-fieldset" disabled={saving}>
          <legend>Available slots <small>IST</small></legend>
          {!canQuery ? <p className="field-hint">Choose a doctor and a date from today onward.</p>
            : !availability ? <Loading>Checking availability…</Loading>
              : availability.error ? <ErrorBox message={availability.error} retry={() => setRetry((attempt) => attempt + 1)} />
                : !slots.length ? <p className="slot-empty" role="status">No open slots on this date. {edit ? 'Try another date.' : 'Try another date or doctor.'}</p>
                  : <div className="slot-grid">{slots.map((slot) => (
                    <label className="slot-option" key={slot}>
                      <input type="radio" name={`${id}-time`} value={slot} checked={availableTime === slot} onChange={() => { setTime(slot); setProblem(''); }} />
                      <span>{slot}</span>
                    </label>
                  ))}</div>}
        </fieldset>
        {!edit ? <div className="patient-fields">
          <label className="field"><span>Patient name</span><input name="patientName" value={patientName} placeholder="e.g. Alex Demo" autoComplete="off" required disabled={saving} onChange={(event) => setPatientName(event.target.value)} /></label>
          <label className="field"><span>Phone</span><input name="phone" type="tel" inputMode="numeric" pattern={demoPhone.source} maxLength={10} value={phone} placeholder="0000000042" autoComplete="off" aria-describedby={`${id}-synthetic-hint`} required disabled={saving} onChange={(event) => setPhone(event.target.value)} /></label>
          <p id={`${id}-synthetic-hint`} className="field-hint">Use a fictional name and a demo phone from 0000000000 to 0000000099.</p>
        </div> : null}
        {problem ? <ErrorBox message={problem} /> : null}
      </div>
      <div className={edit ? 'dialog-actions' : 'booking-actions'}>
        {onDismiss ? <button type="button" className="btn btn-secondary" disabled={saving} onClick={onDismiss}>Keep original</button> : null}
        <button type="submit" className="btn btn-primary" disabled={saving || !availableTime}>
          {saving ? 'Saving…' : edit ? 'Save new time' : 'Book appointment'}
        </button>
      </div>
    </form>
  );
}

function AppointmentDialog({ api, action, doctors, today, version, onDismiss, onSave, onStale }: {
  api: AppointmentApi;
  action: AppointmentAction;
  doctors: Doctor[];
  today: string;
  version: number;
  onDismiss: () => void;
  onSave: (appointment: Appointment) => void;
  onStale: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const { kind, appointment } = action;

  async function cancelAppointment() {
    setSaving(true);
    setProblem('');
    try {
      const result = await api.updateAppointment(appointment, { status: 'cancelled' });
      onSave(result.appointment);
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'appointment_changed') {
        onStale();
        return;
      }
      setProblem(errorMessage(failure, 'Could not cancel this appointment. Try again.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={kind === 'cancel' ? 'Cancel appointment' : 'Reschedule appointment'} locked={saving} onDismiss={onDismiss}>
      {(descriptionId) => <>
        <p className="dialog-copy" id={descriptionId}><strong>{appointment.patientName}</strong> · {formatDate(appointment.date)} at {appointment.time} IST.{kind === 'cancel' ? ' The appointment will stay in the schedule as cancelled.' : ' Choose a new date and time with the same doctor.'}</p>
        {kind === 'reschedule' ? <BookingForm api={api} doctors={doctors} today={today} version={version} edit={appointment} onSaving={setSaving} onDismiss={onDismiss} onSave={onSave} onStale={onStale} /> : <>
          {problem ? <ErrorBox message={problem} /> : null}
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" disabled={saving} onClick={onDismiss}>Keep appointment</button>
            <button type="button" className="btn btn-danger" disabled={saving} onClick={() => void cancelAppointment()}>{saving ? 'Cancelling…' : 'Cancel appointment'}</button>
          </div>
        </>}
      </>}
    </Modal>
  );
}

const allAppointments = { query: '', doctor: 'all', range: 'all', status: 'all' };

export function Appointments({ api, doctors, appointments, today, openBooking, onChange, onRefresh }: {
  api: AppointmentApi;
  doctors: Doctor[];
  appointments: Appointment[];
  today: string;
  openBooking: boolean;
  onChange: (appointment: Appointment) => void;
  onRefresh: () => void;
}) {
  const [filters, setFilters] = useState(allAppointments);
  const [action, setAction] = useState<AppointmentAction | null>(null);
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState('');
  const [showConflict, setShowConflict] = useState(false);
  const bookingPanel = useRef<HTMLElement>(null);
  const schedulePanel = useRef<HTMLElement>(null);
  const doctorSelect = useRef<HTMLSelectElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const doctorNames = new Map(doctors.map((doctor) => [doctor.id, doctor.name]));
  const query = filters.query.trim().normalize('NFC').toLowerCase();
  const weekEnd = new Date(Date.parse(`${today}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
  const filtered = Boolean(filters.query || filters.doctor !== 'all' || filters.range !== 'all' || filters.status !== 'all');

  function matches(appointment: Appointment) {
    return (filters.doctor === 'all' || filters.doctor === appointment.doctorId) &&
      (filters.status === 'all' || filters.status === appointment.status) &&
      (filters.range === 'all' || (filters.range === 'today' ? appointment.date === today : appointment.date >= today && appointment.date <= weekEnd)) &&
      (!query || appointment.patientName.normalize('NFC').toLowerCase().includes(query) || appointment.phone.includes(query));
  }

  const visible = appointments.filter(matches).sort(compareAppointments);

  function focusBooking() {
    bookingPanel.current?.scrollIntoView({ block: 'nearest' });
    if (doctorSelect.current && !doctorSelect.current.disabled) doctorSelect.current.focus({ preventScroll: true });
    else bookingPanel.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!openBooking) return;
    const frame = requestAnimationFrame(focusBooking);
    return () => cancelAnimationFrame(frame);
  }, [openBooking]);

  function openAction(nextAction: AppointmentAction, button: HTMLButtonElement) {
    trigger.current = button;
    setShowConflict(false);
    setNotice('');
    setAction(nextAction);
  }

  function dismissAction() {
    setAction(null);
    requestAnimationFrame(() => {
      if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
      else schedulePanel.current?.focus({ preventScroll: true });
    });
  }

  function refreshChangedAppointment() {
    setShowConflict(true);
    setVersion((current) => current + 1);
    dismissAction();
    onRefresh();
  }

  function save(appointment: Appointment) {
    const message = action?.kind === 'cancel' ? 'Appointment cancelled' : action?.kind === 'reschedule' ? 'Appointment rescheduled' : 'Appointment booked';
    onChange(appointment);
    setVersion((current) => current + 1);
    setNotice(`${message}: ${appointment.patientName}, ${formatDate(appointment.date)} at ${appointment.time} IST.`);
    if (!matches(appointment)) setFilters(allAppointments);
    if (action) dismissAction();
  }

  return (
    <>
      <PageHeader title="Appointments" description="Review the clinic schedule and manage bookings." action={<button className="btn btn-secondary" type="button" onClick={focusBooking}><Plus size={16} aria-hidden="true" />New appointment</button>} />
      <div role="status" className={notice ? 'success-notice' : 'sr-only'}>{notice ? <><CheckCircle2 size={18} aria-hidden="true" /><span>{notice}</span></> : null}</div>
      {showConflict ? <ErrorBox message="This appointment changed. Review the latest schedule before trying again." /> : null}
      <div className="appointments-grid">
        <section className="panel schedule-panel" ref={schedulePanel} tabIndex={-1} aria-label="Appointment schedule">
          <PanelHeader title="Schedule" description="All appointments use clinic time (IST)." />
          <div className="schedule-filters" role="group" aria-label="Schedule filters">
            <label>Search appointments
              <input ref={searchInput} type="search" placeholder="Name or phone" value={filters.query} onChange={(event) => setFilters({ ...filters, query: event.target.value })} />
            </label>
            <label>Date range
              <select value={filters.range} onChange={(event) => setFilters({ ...filters, range: event.target.value })}>
                <option value="all">All dates</option><option value="today">Today</option><option value="week">Next 7 days</option>
              </select>
            </label>
            <label>Doctor
              <select aria-label="Schedule doctor" value={filters.doctor} onChange={(event) => setFilters({ ...filters, doctor: event.target.value })}>
                <option value="all">All doctors</option>
                {doctors.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
              </select>
            </label>
            <label>Status
              <select aria-label="Appointment status" value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
                <option value="all">All statuses</option><option value="booked">Booked</option><option value="cancelled">Cancelled</option>
              </select>
            </label>
          </div>
          <div className="schedule-results">
            <p aria-live="polite" aria-atomic="true">{filtered ? `${visible.length} of ${appointments.length} appointments` : `${visible.length} ${visible.length === 1 ? 'appointment' : 'appointments'}`}</p>
            {filtered ? <button type="button" className="btn btn-quiet btn-small" onClick={() => {
              setFilters(allAppointments);
              searchInput.current?.focus();
            }}>Clear filters</button> : null}
          </div>
          {visible.length === 0 ? <EmptyState icon={CalendarDays} title={appointments.length ? 'No matching appointments' : 'No appointments yet'} text={appointments.length ? 'Try a different name, date, doctor or status.' : 'Find an open slot to add a fictional patient booking.'} /> : (
            <>
            <div className="ledger-columns schedule-columns" aria-hidden="true"><span>Time (IST)</span><span>Patient and doctor</span><span>Status and actions</span></div>
            <ul className="data-list">
              {visible.map((appointment) => (
                <li key={appointment.id} className="schedule-record">
                  <time className="schedule-time" dateTime={`${appointment.date}T${appointment.time}+05:30`} aria-label={`${formatDate(appointment.date)} at ${appointment.time} IST`}><strong>{appointment.time}</strong><span>{appointment.date.slice(8)} {formatMonth(appointment.date)} {appointment.date.slice(0, 4)}</span></time>
                  <div className="row-text"><h3>{appointment.patientName}</h3><p>{doctorNames.get(appointment.doctorId) ?? 'Doctor not listed'}</p><p className="numeric">{appointment.phone}</p></div>
                  <div className="schedule-work">
                    <Status value={appointment.status} />
                    {appointment.status === 'booked' ? <div className="schedule-actions" role="group" aria-label={`Actions for ${appointment.patientName}`}>
                      <button type="button" className="btn btn-secondary btn-small" onClick={(event) => openAction({ kind: 'reschedule', appointment }, event.currentTarget)}>Reschedule</button>
                      <button type="button" className="btn btn-quiet btn-small" onClick={(event) => openAction({ kind: 'cancel', appointment }, event.currentTarget)}>Cancel</button>
                    </div> : null}
                  </div>
                </li>
              ))}
            </ul>
            </>
          )}
        </section>
        <section className="panel booking-panel" ref={bookingPanel} tabIndex={-1} aria-label="Find a slot">
          <PanelHeader title="Find a slot" description="Book a visit for a fictional patient." />
          <BookingForm api={api} doctors={doctors} today={today} version={version} doctorRef={doctorSelect} onSave={save} />
        </section>
      </div>
      {action ? <AppointmentDialog api={api} action={action} doctors={doctors} today={today} version={version} onDismiss={dismissAction} onSave={save} onStale={refreshChangedAppointment} /> : null}
    </>
  );
}
