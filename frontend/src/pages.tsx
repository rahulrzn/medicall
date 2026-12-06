import { ArrowRight, CalendarDays, Check, ChevronDown, LockKeyhole, Phone, PhoneOutgoing, Stethoscope } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { errorMessage } from './api';
import type { Call, Callback, Clinic, ClinicDetail, Doctor, WorkspaceApi, WorkspaceOverview } from './api';
import { demoPhone } from './appointments';
import { compareAppointments, formatDate, formatDuration, formatMonth, formatTimestamp, humanize, newestFirst } from './dates';
import { EmptyState, ErrorBox, PanelHeader, Status, TextLink } from './ui';

const callIntentLabels = new Map([
  ['faq', 'Clinic question'],
  ['staff', 'Staff request'],
  ['booking', 'Appointment booking'],
  ['availability', 'Appointment availability'],
]);

const callOutcomeLabels = new Map([
  ['faq_answered', 'Clinic question answered'],
  ['booked', 'Appointment booked'],
  ['availability_provided', 'Availability shared'],
  ['callback_queued', 'Callback queued'],
  ['safety_redirect', 'Directed to urgent help'],
]);

function ReceptionStation() {
  return (
    <section className="reception-station" aria-labelledby="reception-title">
      <h2 id="reception-title">Voice receptionist</h2>
      <p className="reception-copy">Try a clinic question, booking or callback by speaking or typing. This demo does not connect to a phone line.</p>
      <a href="#voice" className="btn btn-primary">Open voice receptionist <ArrowRight size={16} aria-hidden="true" /></a>
    </section>
  );
}

export function Dashboard({ overview, date, time, staffPreview = false }: { overview: WorkspaceOverview; date: string; time: string; staffPreview?: boolean }) {
  const { appointments, callbacks, calls = [], doctors } = overview;
  const appointmentsHref = staffPreview ? '#staff/appointments' : '#appointments';
  const callbacksHref = staffPreview ? '#staff/callbacks' : '#callbacks';
  const booked = appointments.filter((item) => item.status === 'booked');
  const upcoming = booked.filter((item) => item.date > date || (item.date === date && item.time >= time)).sort(compareAppointments).slice(0, 4);
  const pending = newestFirst(callbacks.filter((item) => item.status === 'pending'));
  const latestCalls = staffPreview ? [] : newestFirst(calls).slice(0, 3);
  const doctorNames = new Map(doctors.map(({ id, name }) => [id, name]));
  const metrics = [
    { label: 'Booked today', value: booked.filter((item) => item.date === date).length, href: appointmentsHref },
    ...(staffPreview ? [] : [{ label: 'Calls recorded', value: calls.length, href: '#calls' }]),
    { label: 'Pending callbacks', value: pending.length, href: callbacksHref },
  ];

  return (
    <div className={staffPreview ? 'dashboard-stack staff-dashboard' : 'dashboard-stack'}>
      <section aria-label="Front desk summary">
        <div className="overview-caption"><h2>Front desk summary</h2><span><time dateTime={date}>{formatDate(date, true)}</time> · IST</span></div>
        <div className="overview-band">
          {metrics.map(({ label, value, href }) => (
            <a className="metric" href={href} key={label}>
              <strong>{value}</strong><span>{label}</span><ArrowRight size={15} aria-hidden="true" />
            </a>
          ))}
        </div>
      </section>
      <div className="dashboard-grid">
        <section className="panel" aria-label="Upcoming appointments">
          <PanelHeader title="Upcoming appointments" description="Next booked visits · IST"><TextLink href={appointmentsHref}>View schedule</TextLink></PanelHeader>
          {upcoming.length ? <ul className="data-list">
            {upcoming.map((item) => (
              <li key={item.id} className="preview-row appointment-preview">
                <time className="visit-time" dateTime={`${item.date}T${item.time}+05:30`}>
                  <strong>{item.time}</strong><span>{item.date === date ? 'Today' : `${item.date.slice(8)} ${formatMonth(item.date)}`}</span>
                </time>
                <span className="row-text"><strong>{item.patientName}</strong><small>{doctorNames.get(item.doctorId) ?? 'Doctor not listed'}</small></span>
              </li>
            ))}
          </ul> : <EmptyState icon={CalendarDays} title="Nothing scheduled next" text="New bookings will appear here once they are on the schedule."><TextLink href={`${appointmentsHref}/new`}>Find a slot</TextLink></EmptyState>}
        </section>
        {staffPreview ? null : <ReceptionStation />}
        <section className="panel" aria-label="Callback queue">
          <PanelHeader title="Callback queue" description="Requests awaiting follow-up"><TextLink href={callbacksHref}>View queue</TextLink></PanelHeader>
          {pending.length ? <ul className="data-list">
            {pending.slice(0, 3).map((item) => <li className="preview-row" key={item.id}>
              <span className="row-text"><strong>{item.callerName || 'Unknown caller'}</strong>
                <small>{item.reason === 'staff' ? 'Staff request' : humanize(item.reason)} · <time dateTime={item.createdAt}>{formatTimestamp(item.createdAt)}</time></small>
              </span>
              <Status value={item.status} />
            </li>)}
          </ul> : <EmptyState icon={PhoneOutgoing} title="No callbacks waiting" text="Follow-up requests will appear here as they come in." />}
        </section>
        {staffPreview ? null : <section className="panel" aria-label="Recent calls">
          <PanelHeader title="Recent calls"><TextLink href="#calls">Call history</TextLink></PanelHeader>
          {latestCalls.length ? <ul className="data-list">
            {latestCalls.map((call) => <li className="preview-row" key={call.id}>
              <span className="row-text"><strong>{call.callerName || 'Unknown caller'}</strong>
                <small>{callIntentLabels.get(call.intent) ?? humanize(call.intent)} · <time dateTime={call.createdAt}>{formatTimestamp(call.createdAt)}</time></small>
              </span>
              <Status value={call.status} />
            </li>)}
          </ul> : <EmptyState icon={Phone} title="No calls recorded" text="Completed demo calls will appear here." />}
        </section>}
      </div>
    </div>
  );
}

export function CallHistory({ calls, callbacks, staffPreview = false }: { calls: Call[]; callbacks: Callback[]; staffPreview?: boolean }) {
  const callbackStatuses = new Map(callbacks.map(({ id, status }) => [id, status]));
  return (
    <section className="panel">
      <PanelHeader title="Call log" description={`${calls.length} ${calls.length === 1 ? 'call' : 'calls'} recorded · Newest first`} />
      {calls.length === 0 ? <EmptyState icon={Phone} title="No calls recorded" text={staffPreview ? 'No calls have been recorded in this preview workspace.' : 'Try the voice demo and return here to review the call.'}>
        {staffPreview ? null : <TextLink href="#voice">Open voice receptionist</TextLink>}
      </EmptyState> : (
        <>
        <div className="ledger-columns call-columns" aria-hidden="true"><span>Caller</span><span>Intent and outcome</span><span>Status</span><span>Logged at (IST)</span></div>
        <ul className="data-list">
          {newestFirst(calls).map((call) => (
            <li className="record" key={call.id}>
              <div className="call-columns ledger-row">
                <div className="row-text"><h3>{call.callerName || 'Unknown caller'}</h3><p className="numeric">{call.phone || 'Phone not recorded'}</p></div>
                <dl className="row-text">
                  <div><dt className="sr-only">Intent</dt><dd>{callIntentLabels.get(call.intent) ?? humanize(call.intent)}</dd></div>
                  <div><dt className="sr-only">Outcome</dt><dd>{callOutcomeLabels.get(call.outcome) ?? (call.outcome ? (call.outcome.includes('_') && !call.outcome.includes(' ') ? humanize(call.outcome) : call.outcome) : 'Not recorded')}</dd></div>
                </dl>
                <Status value={call.status} />
                <div className="record-meta"><time dateTime={call.createdAt}>{formatTimestamp(call.createdAt)}</time><span>{formatDuration(call.durationSeconds)}</span></div>
              </div>
              <dl className="call-summary">
                <dt>Summary</dt><dd>{call.summary || 'No summary recorded'}</dd>
              </dl>
              {call.callbackId ? <div className="call-callback"><TextLink href={staffPreview ? '#staff/callbacks' : '#callbacks'}>{callbackStatuses.has(call.callbackId) ? `Callback: ${humanize(callbackStatuses.get(call.callbackId)!)}` : 'Callback requested'}</TextLink></div> : null}
            </li>
          ))}
        </ul>
        </>
      )}
    </section>
  );
}

function CallbackRow({ item, completeCallback, onChange }: { item: Callback; completeCallback: WorkspaceApi['completeCallback']; onChange: (callback: Callback) => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const restoreFocus = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (item.status === 'completed' && restoreFocus.current) {
      restoreFocus.current = false;
      heading.current?.focus({ preventScroll: true });
    }
  }, [item.status]);

  async function markComplete() {
    setSaving(true);
    setError('');
    try {
      const { callback } = await completeCallback(item.id);
      restoreFocus.current = true;
      onChange(callback);
    } catch (failure) {
      setError(errorMessage(failure, 'Could not update this callback. Try again.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="record">
      <div className="callback-columns ledger-row">
        <div className="row-text"><h3 ref={heading} tabIndex={-1}>{item.callerName || 'Unknown caller'}</h3><p className="numeric">{item.phone || 'Phone not recorded'}</p></div>
        <div className="row-text"><p>{item.reason === 'staff' ? 'Staff request' : humanize(item.reason)}</p><p className="record-meta"><time dateTime={item.createdAt}>{formatTimestamp(item.createdAt)}</time></p></div>
        <div className="schedule-work"><Status value={item.status} />
          {item.status === 'pending' ? <button type="button" className="btn btn-secondary btn-small" disabled={saving} onClick={() => void markComplete()}><Check size={15} aria-hidden="true" />{saving ? 'Saving…' : 'Mark complete'}</button> : null}
        </div>
      </div>
      {error ? <ErrorBox message={error} /> : null}
    </li>
  );
}

function CallbackForm({ createCallback, onChange }: { createCallback: WorkspaceApi['createCallback']; onChange: (callback: Callback) => void }) {
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const callerName = String(fields.get('callerName') ?? '').trim();
    const phone = String(fields.get('phone') ?? '');
    if (!callerName || !demoPhone.test(phone)) {
      setProblem('Enter a fictional caller name and a demo phone from 0000000000 to 0000000099.');
      return;
    }

    setProblem('');
    setSaving(true);
    try {
      const { callback } = await createCallback({ callerName, phone, reason: 'staff' });
      form.reset();
      onChange(callback);
    } catch (error) {
      setProblem(errorMessage(error, 'Could not add the callback. Try again.'));
    } finally {
      setSaving(false);
    }
  }

  return <form className="staff-form" autoComplete="off" onSubmit={(event) => void submit(event)}>
    <p className="field-hint" id="staff-callback-help">Use a fictional name and a demo number from 0000000000 to 0000000099.</p>
    <div className="staff-callback-fields">
      <label className="field">Caller name<input name="callerName" required disabled={saving} /></label>
      <label className="field">Phone<input name="phone" type="tel" inputMode="numeric" maxLength={10} required disabled={saving} aria-describedby="staff-callback-help" /></label>
      <button type="submit" className="btn btn-secondary" disabled={saving}>{saving ? 'Adding…' : 'Add callback'}</button>
    </div>
    {problem ? <ErrorBox message={problem} /> : null}
  </form>;
}

export function Callbacks({ api, callbacks, onChange, allowCreate = false }: {
  api: Pick<WorkspaceApi, 'createCallback' | 'completeCallback'>;
  callbacks: Callback[];
  onChange: (callback: Callback) => void;
  allowCreate?: boolean;
}) {
  const pending = callbacks.filter((callback) => callback.status === 'pending').length;
  const [announcement, setAnnouncement] = useState('');

  return (
    <section className="panel">
      <PanelHeader title="Follow-up queue" description={`${pending} pending · ${callbacks.length - pending} completed`} />
      <div className="sr-only" role="status">{announcement}</div>
      {allowCreate ? <CallbackForm createCallback={api.createCallback} onChange={(added) => {
        onChange(added);
        setAnnouncement(`Callback for ${added.callerName} added.`);
      }} /> : null}
      {callbacks.length === 0 ? <EmptyState icon={PhoneOutgoing} title="No callback requests" text="If a caller asks for a follow-up, you’ll find it here." /> : (
        <>
        <div className="ledger-columns callback-columns" aria-hidden="true"><span>Caller</span><span>Request and time (IST)</span><span>Status and actions</span></div>
        <ul className="data-list">
          {newestFirst(callbacks).sort((first, second) => Number(first.status === 'completed') - Number(second.status === 'completed')).map((item) => (
            <CallbackRow key={item.id} item={item} completeCallback={api.completeCallback} onChange={(updated) => {
              onChange(updated);
              setAnnouncement(`Callback for ${updated.callerName || 'unknown caller'} marked complete.`);
            }} />
          ))}
        </ul>
        </>
      )}
    </section>
  );
}

function DetailValue({ value }: { value: ClinicDetail }) {
  if (value === null || value === '' || value === undefined) return <span>Not listed</span>;
  if (Array.isArray(value)) return value.length ? <ul className="detail-list">{value.map((entry, index) => <li key={index}><DetailValue value={entry} /></li>)}</ul> : <span>Not listed</span>;
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) return <span>Not listed</span>;
    return <dl className="detail-map">{entries.map(([label, entry]) => <div key={label}><dt>{humanize(label)}</dt><dd><DetailValue value={entry} /></dd></div>)}</dl>;
  }
  return <span>{typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value}</span>;
}

export function ClinicSettings({ clinic, doctors, staffPreview = false }: { clinic: Clinic; doctors: Doctor[]; staffPreview?: boolean }) {
  return (
    <div className="settings-grid">
      <section className="panel settings-profile">
        <PanelHeader title={clinic.name} description={staffPreview ? 'Fictional clinic profile' : 'Fictional dental clinic'}><span className="read-only"><LockKeyhole size={13} aria-hidden="true" />Read-only</span></PanelHeader>
        <dl className="settings-details">
          <div><dt>Address</dt><dd>{clinic.address}</dd></div>
          <div><dt>Phone</dt><dd className="numeric">{clinic.phone}</dd></div>
          <div><dt>Email</dt><dd>{clinic.email}</dd></div>
          <div><dt>Timezone</dt><dd>{clinic.timezone} (IST)</dd></div>
          <div><dt>Clinic hours</dt><dd><DetailValue value={clinic.hours} /></dd></div>
        </dl>
      </section>
      <section className="panel">
        <PanelHeader title="Appointment policy" />
        <div className="settings-copy"><DetailValue value={clinic.appointmentPolicy} /></div>
      </section>
      <section className="panel">
        <PanelHeader title="Doctors" description="Specialties, appointment lengths, and hours" />
        {doctors.length ? <ul className="data-list">
          {doctors.map((doctor) => <li key={doctor.id} className="doctor-row">
            <div><h3>{doctor.name}</h3><p>{doctor.specialty} · {doctor.durationMinutes} min per appointment</p><div className="doctor-hours"><strong>Hours</strong><DetailValue value={doctor.hours} /></div></div>
          </li>)}
        </ul> : <EmptyState icon={Stethoscope} title="No doctors listed" text={staffPreview ? 'No doctor schedule is configured for this workspace.' : 'The clinic has not published a doctor schedule.'} />}
      </section>
      <section className="panel">
        <PanelHeader title="Frequently asked questions" description={staffPreview ? 'These workspace FAQs are not used by the public demo assistant.' : 'Answers the assistant can reference'} />
        {clinic.faqs.length ? <div className="faq-list">{clinic.faqs.map(({ id, question, answer }) => (
          <details key={id}><summary>{question}<ChevronDown size={17} aria-hidden="true" /></summary><p>{answer}</p></details>
        ))}</div> : <div className="settings-copy">No FAQs listed.</div>}
      </section>
    </div>
  );
}
