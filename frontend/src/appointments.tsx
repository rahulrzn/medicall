import { CalendarClock, CalendarDays, CalendarPlus, CheckCircle2, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, Ref } from 'react';
import { ApiError, createAppointment, errorMessage, getAvailability, updateAppointment } from './api';
import type { Appointment, Doctor } from './api';
import { compareAppointments, formatDate } from './dates';
import { EmptyState, ErrorBox, Loading, Modal, PageHeader, PanelHeader, Status } from './ui';

type SlotResult = { key: string; slots: string[]; error?: string };
type AppointmentAction = { kind: 'reschedule' | 'cancel'; appointment: Appointment };

const demoPhone = /^00000000[0-9]{2}$/;

function BookingForm({ doctors, today, version, edit, doctorRef, onSaving, onSave, onDismiss }: {
  doctors: Doctor[];
  today: string;
  version: number;
  edit?: Appointment;
  doctorRef?: Ref<HTMLSelectElement>;
  onSaving?: (saving: boolean) => void;
  onSave: (appointment: Appointment) => void;
  onDismiss?: () => void;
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
    getAvailability(doctorId, date, controller.signal).then(
      ({ slots }) => { if (!controller.signal.aborted) setResult({ key, slots: [...new Set(slots)].sort() }); },
      (failure: unknown) => {
        if (!controller.signal.aborted) setResult({ key, slots: [], error: errorMessage(failure, 'Could not load available slots. Try again.') });
      },
    );
    return () => controller.abort();
  }, [canQuery, doctorId, date, key]);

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
        ? await updateAppointment(edit.id, { date, time: availableTime })
        : await createAppointment({ doctorId, date, time: availableTime, patientName: name, phone });
      setTime('');
      setPatientName('');
      setPhone('');
      onSave(appointment);
    } catch (failure) {
      setProblem(errorMessage(failure, edit ? 'Could not reschedule the appointment. Try again.' : 'Could not book the appointment. Try again.'));
      if (failure instanceof ApiError && (failure.status === 409 || failure.code === 'slot_unavailable')) {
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
          <CalendarPlus aria-hidden="true" size={17} />{saving ? 'Saving…' : edit ? 'Save new time' : 'Book appointment'}
        </button>
      </div>
    </form>
  );
}

function AppointmentDialog({ action, doctors, today, version, onDismiss, onSave }: {
  action: AppointmentAction;
  doctors: Doctor[];
  today: string;
  version: number;
  onDismiss: () => void;
  onSave: (appointment: Appointment) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const { kind, appointment } = action;

  async function cancelAppointment() {
    setSaving(true);
    setProblem('');
    try {
      const result = await updateAppointment(appointment.id, { status: 'cancelled' });
      onSave(result.appointment);
    } catch (failure) {
      setProblem(errorMessage(failure, 'Could not cancel this appointment. Try again.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={kind === 'cancel' ? 'Cancel appointment' : 'Reschedule appointment'} locked={saving} onDismiss={onDismiss}>
      {(descriptionId) => <>
        <p className="dialog-copy" id={descriptionId}><strong>{appointment.patientName}</strong> · {formatDate(appointment.date)} at {appointment.time} IST.{kind === 'cancel' ? ' The appointment will stay in the schedule as cancelled.' : ' Choose a new date and time with the same doctor.'}</p>
        {kind === 'reschedule' ? <BookingForm doctors={doctors} today={today} version={version} edit={appointment} onSaving={setSaving} onDismiss={onDismiss} onSave={onSave} /> : <>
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

export function Appointments({ doctors, appointments, today, openBooking, onChange }: {
  doctors: Doctor[];
  appointments: Appointment[];
  today: string;
  openBooking: boolean;
  onChange: (appointment: Appointment) => void;
}) {
  const [filter, setFilter] = useState('all');
  const [action, setAction] = useState<AppointmentAction | null>(null);
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState('');
  const bookingPanel = useRef<HTMLElement>(null);
  const schedulePanel = useRef<HTMLElement>(null);
  const doctorSelect = useRef<HTMLSelectElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const doctorNames = new Map(doctors.map((doctor) => [doctor.id, doctor.name]));
  const visible = appointments.filter((item) => filter === 'all' || item.status === filter).sort(compareAppointments);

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

  function dismissAction() {
    setAction(null);
    requestAnimationFrame(() => {
      if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
      else schedulePanel.current?.focus({ preventScroll: true });
    });
  }

  function save(appointment: Appointment) {
    const message = action?.kind === 'cancel' ? 'Appointment cancelled' : action?.kind === 'reschedule' ? 'Appointment rescheduled' : 'Appointment booked';
    onChange(appointment);
    setVersion((current) => current + 1);
    setNotice(`${message}: ${appointment.patientName}, ${formatDate(appointment.date)} at ${appointment.time} IST.`);
    if (filter !== 'all' && filter !== appointment.status) setFilter('all');
    if (action) dismissAction();
  }

  return (
    <>
      <PageHeader title="Appointments" description="View the schedule, find an open slot, or update a booking." action={<button className="btn btn-primary" type="button" onClick={focusBooking}><Plus size={18} aria-hidden="true" />New appointment</button>} />
      <div role="status" className={notice ? 'success-notice' : 'sr-only'}>{notice ? <><CheckCircle2 size={18} aria-hidden="true" /><span>{notice}</span></> : null}</div>
      <div className="appointments-grid">
        <section className="panel schedule-panel" ref={schedulePanel} tabIndex={-1} aria-label="Appointment schedule">
          <PanelHeader title="Schedule" description="All appointments use clinic time (IST).">
            <select className="status-filter" aria-label="Appointment status" value={filter} onChange={(event) => setFilter(event.target.value)}>
              <option value="all">All statuses</option><option value="booked">Booked</option><option value="cancelled">Cancelled</option>
            </select>
          </PanelHeader>
          {visible.length === 0 ? <EmptyState icon={CalendarDays} title={appointments.length ? 'No matching appointments' : 'No appointments yet'} text={appointments.length ? 'Select another status to see more bookings.' : 'Find an open slot to add a fictional patient booking.'} /> : (
            <ul className="data-list">
              {visible.map((appointment) => (
                <li key={appointment.id} className="schedule-record">
                  <div className="schedule-record-top">
                    <div className="schedule-time"><CalendarClock size={17} aria-hidden="true" /><time dateTime={`${appointment.date}T${appointment.time}+05:30`}>{formatDate(appointment.date)} <strong>{appointment.time}</strong></time></div>
                    <Status value={appointment.status} />
                  </div>
                  <div className="schedule-record-bottom">
                    <div className="row-text"><h3>{appointment.patientName}</h3><p>{doctorNames.get(appointment.doctorId) ?? 'Doctor not listed'} · <span className="numeric">{appointment.phone}</span></p></div>
                    {appointment.status === 'booked' ? <div className="schedule-actions" role="group" aria-label={`Actions for ${appointment.patientName}`}>
                      <button type="button" className="btn btn-secondary btn-small" onClick={(event) => { trigger.current = event.currentTarget; setAction({ kind: 'reschedule', appointment }); }}>Reschedule</button>
                      <button type="button" className="btn btn-quiet btn-small" onClick={(event) => { trigger.current = event.currentTarget; setAction({ kind: 'cancel', appointment }); }}>Cancel</button>
                    </div> : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="panel booking-panel" ref={bookingPanel} tabIndex={-1} aria-label="Find a slot">
          <PanelHeader title="Find a slot" description="Book a visit for a fictional patient." />
          <BookingForm doctors={doctors} today={today} version={version} doctorRef={doctorSelect} onSave={save} />
        </section>
      </div>
      {action ? <AppointmentDialog action={action} doctors={doctors} today={today} version={version} onDismiss={dismissAction} onSave={save} /> : null}
    </>
  );
}
