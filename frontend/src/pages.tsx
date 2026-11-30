import { ArrowRight, AudioLines, Building2, CalendarCheck, CalendarDays, Check, ChevronDown, Clock3, LockKeyhole, Phone, PhoneOutgoing, Stethoscope } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { completeCallback, errorMessage } from './api';
import type { Call, Callback, Clinic, ClinicDetail, Doctor, Overview } from './api';
import { compareAppointments, formatDate, formatDuration, formatMonth, formatTimestamp, humanize, newestFirst } from './dates';
import { EmptyState, ErrorBox, PanelHeader, Status, TextLink } from './ui';

function VoiceCard() {
  return (
    <section className="demo-card">
      <svg className="signal-illustration" viewBox="0 0 300 180" fill="none" aria-hidden="true">
        <path d="M1 91h298M150 10v160" stroke="#466575" strokeDasharray="2 5" />
        <path d="M3 91h36l10-10 12 21 14-43 15 67 14-53 14 29 14-71 17 118 17-119 14 72 14-32 14 55 14-64 13 41 11-20 11 9h44" stroke="#9de4d0" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M70 29h-9v9m168-9h9v9M61 145v9h9m168-9v9h-9" stroke="#638794" />
        <circle cx="39" cy="91" r="3" fill="#9de4d0" /><circle cx="256" cy="91" r="3" fill="#9de4d0" />
      </svg>
      <span className="demo-card-icon"><AudioLines size={22} aria-hidden="true" /></span>
      <h2>Try the AI receptionist</h2>
      <p>Simulate a call to ask about the clinic, book a visit, or request a callback.</p>
      <a href="#demo" className="btn btn-demo">Open Voice Demo <ArrowRight size={16} aria-hidden="true" /></a>
    </section>
  );
}

export function Dashboard({ overview, date, time }: { overview: Overview; date: string; time: string }) {
  const { appointments, callbacks, calls, doctors } = overview;
  const booked = appointments.filter((item) => item.status === 'booked');
  const upcoming = booked.filter((item) => item.date > date || (item.date === date && item.time >= time)).sort(compareAppointments).slice(0, 4);
  const pending = newestFirst(callbacks.filter((item) => item.status === 'pending'));
  const latestCalls = newestFirst(calls).slice(0, 3);
  const doctorNames = new Map(doctors.map(({ id, name }) => [id, name]));
  const metrics = [
    { label: 'Booked today', value: booked.filter((item) => item.date === date).length, icon: CalendarCheck, tone: 'teal', href: '#appointments' },
    { label: 'Calls recorded', value: calls.length, icon: Phone, tone: 'blue', href: '#calls' },
    { label: 'Pending callbacks', value: pending.length, icon: PhoneOutgoing, tone: 'amber', href: '#callbacks' },
  ];

  return (
    <div className="dashboard-stack">
      <section aria-label="Front desk summary">
        <div className="overview-caption"><h2>Front desk summary</h2><span><Clock3 size={15} aria-hidden="true" /><time dateTime={date}>{formatDate(date, true)}</time> · IST</span></div>
        <div className="overview-band">
          {metrics.map(({ label, value, icon: Icon, tone, href }) => (
            <a className="metric" href={href} key={label}>
              <span className={`metric-icon metric-${tone}`}><Icon size={20} strokeWidth={1.75} aria-hidden="true" /></span>
              <span className="metric-data"><span>{label}</span><strong>{value}</strong></span>
              <ArrowRight className="metric-arrow" size={16} aria-hidden="true" />
            </a>
          ))}
        </div>
      </section>
      <div className="dashboard-grid">
        <section className="panel">
          <PanelHeader title="Upcoming appointments" description="Next booked visits · IST"><TextLink href="#appointments">Schedule</TextLink></PanelHeader>
          {upcoming.length ? <ul className="data-list">
            {upcoming.map((item) => (
              <li key={item.id} className="preview-row appointment-preview">
                <time dateTime={item.date} className="date-tile" aria-label={formatDate(item.date)}><strong>{item.date.slice(8)}</strong><span>{formatMonth(item.date)}</span></time>
                <span className="row-text"><strong>{item.patientName}</strong><small>{doctorNames.get(item.doctorId) ?? 'Doctor not listed'}</small></span>
                <time dateTime={item.time} className="preview-time">{item.time}</time>
              </li>
            ))}
          </ul> : <EmptyState icon={CalendarDays} title="Nothing scheduled next" text="New bookings will appear here once they are on the schedule."><TextLink href="#appointments/new">Find a slot</TextLink></EmptyState>}
        </section>
        <VoiceCard />
      </div>
      <div className="dashboard-grid dashboard-activity">
        <section className="panel">
          <PanelHeader title="Recent calls"><TextLink href="#calls">Call history</TextLink></PanelHeader>
          {latestCalls.length ? <ul className="data-list">
            {latestCalls.map((call) => <li className="preview-row" key={call.id}>
              <span className="list-icon"><Phone size={17} aria-hidden="true" /></span>
              <span className="row-text"><strong>{call.callerName || 'Unknown caller'}</strong><small>{humanize(call.intent)}</small></span>
              <Status value={call.status} />
            </li>)}
          </ul> : <EmptyState icon={Phone} title="No calls recorded" text="Completed demo calls will appear here." />}
        </section>
        <section className="panel">
          <PanelHeader title="Callback queue"><TextLink href="#callbacks">View queue</TextLink></PanelHeader>
          {pending.length ? <ul className="data-list">
            {pending.slice(0, 3).map((item) => <li className="preview-row" key={item.id}>
              <span className="list-icon"><PhoneOutgoing size={17} aria-hidden="true" /></span>
              <span className="row-text"><strong>{item.callerName || 'Unknown caller'}</strong><small>{item.reason === 'staff' ? 'Staff request' : humanize(item.reason)}</small></span>
              <Status value={item.status} />
            </li>)}
          </ul> : <EmptyState icon={PhoneOutgoing} title="No callbacks waiting" text="Follow-up requests will appear here as they come in." />}
        </section>
      </div>
    </div>
  );
}

export function CallHistory({ calls, callbacks }: { calls: Call[]; callbacks: Callback[] }) {
  const callbackStatuses = new Map(callbacks.map(({ id, status }) => [id, status]));
  return (
    <section className="panel">
      <PanelHeader title="Call log" description={`${calls.length} ${calls.length === 1 ? 'call' : 'calls'} recorded · Newest first`} />
      {calls.length === 0 ? <EmptyState icon={Phone} title="No calls recorded" text="Try the voice demo and return here to review the call."><TextLink href="#demo">Open Voice Demo</TextLink></EmptyState> : (
        <ul className="data-list">
          {newestFirst(calls).map((call) => (
            <li className="record" key={call.id}>
              <div className="record-top">
                <span className="list-icon"><Phone size={18} aria-hidden="true" /></span>
                <div className="row-text"><h3>{call.callerName || 'Unknown caller'}</h3><p>{call.phone || 'Phone not recorded'}</p></div>
                <Status value={call.status} />
                <div className="record-meta"><time dateTime={call.createdAt}>{formatTimestamp(call.createdAt)}</time><span>{formatDuration(call.durationSeconds)}</span></div>
              </div>
              <dl className="call-details">
                <div><dt>Intent</dt><dd>{humanize(call.intent)}</dd></div>
                <div><dt>Outcome</dt><dd>{call.outcome ? (call.outcome.includes('_') && !call.outcome.includes(' ') ? humanize(call.outcome) : call.outcome) : 'Not recorded'}</dd></div>
                <div><dt>Summary</dt><dd>{call.summary || 'No summary recorded'}</dd></div>
              </dl>
              {call.callbackId ? <div className="call-callback"><TextLink href="#callbacks">{callbackStatuses.has(call.callbackId) ? `Callback: ${humanize(callbackStatuses.get(call.callbackId)!)}` : 'Callback requested'}</TextLink></div> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CallbackRow({ item, onChange }: { item: Callback; onChange: (callback: Callback) => void }) {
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
    <li className="record callback-record">
      <div className="record-top">
        <span className="list-icon"><PhoneOutgoing size={18} aria-hidden="true" /></span>
        <div className="row-text"><h3 ref={heading} tabIndex={-1}>{item.callerName || 'Unknown caller'}</h3><p>{item.phone || 'Phone not recorded'}</p></div>
        <Status value={item.status} />
        <div className="record-meta"><time dateTime={item.createdAt}>{formatTimestamp(item.createdAt)}</time></div>
      </div>
      <div className="callback-detail">
        <div><span>Reason for follow-up</span><p>{item.reason === 'staff' ? 'Staff request' : humanize(item.reason)}</p></div>
        {item.status === 'pending' ? <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => void markComplete()}><Check size={17} aria-hidden="true" />{saving ? 'Saving…' : 'Mark complete'}</button> : null}
      </div>
      {error ? <ErrorBox message={error} /> : null}
    </li>
  );
}

export function Callbacks({ callbacks, onChange }: { callbacks: Callback[]; onChange: (callback: Callback) => void }) {
  const pending = callbacks.filter((callback) => callback.status === 'pending').length;
  const [announcement, setAnnouncement] = useState('');

  return (
    <section className="panel">
      <PanelHeader title="Follow-up queue" description={`${pending} pending · ${callbacks.length - pending} completed`} />
      <div className="sr-only" role="status">{announcement}</div>
      {callbacks.length === 0 ? <EmptyState icon={PhoneOutgoing} title="No callback requests" text="If a caller asks for a follow-up, you’ll find it here." /> : (
        <ul className="data-list">
          {newestFirst(callbacks).sort((first, second) => Number(first.status === 'completed') - Number(second.status === 'completed')).map((item) => (
            <CallbackRow key={item.id} item={item} onChange={(updated) => {
              onChange(updated);
              setAnnouncement(`Callback for ${updated.callerName || 'unknown caller'} marked complete.`);
            }} />
          ))}
        </ul>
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

export function ClinicSettings({ clinic, doctors }: { clinic: Clinic; doctors: Doctor[] }) {
  return (
    <div className="settings-grid">
      <section className="panel settings-profile">
        <div className="settings-profile-heading"><span className="metric-icon metric-teal"><Building2 size={23} aria-hidden="true" /></span><div><h2>{clinic.name}</h2><p>Fictional dental clinic</p></div><span className="read-only"><LockKeyhole size={13} aria-hidden="true" />Read-only</span></div>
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
            <span className="list-icon"><Stethoscope size={18} aria-hidden="true" /></span>
            <div><h3>{doctor.name}</h3><p>{doctor.specialty} · {doctor.durationMinutes} min per appointment</p><div className="doctor-hours"><strong>Hours</strong><DetailValue value={doctor.hours} /></div></div>
          </li>)}
        </ul> : <EmptyState icon={Stethoscope} title="No doctors listed" text="The clinic has not published a doctor schedule." />}
      </section>
      <section className="panel">
        <PanelHeader title="Frequently asked questions" description="Answers the assistant can reference" />
        {clinic.faqs.length ? <div className="faq-list">{clinic.faqs.map(({ id, question, answer }) => (
          <details key={id}><summary>{question}<ChevronDown size={17} aria-hidden="true" /></summary><p>{answer}</p></details>
        ))}</div> : <div className="settings-copy">No FAQs listed.</div>}
      </section>
    </div>
  );
}
