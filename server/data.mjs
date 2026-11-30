import { randomUUID } from 'node:crypto';
import * as sqlite from 'node:sqlite';

const Database = sqlite.Database ?? sqlite.DatabaseSync;
const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
const istOffsetMs = 330 * minuteMs;
const bookingDays = 30;
const sessionLifetimeMs = 7 * dayMs;
const maxDuration = 3600;
const limits = { appointments: 200, callbacks: 200, calls: 500 };
const demoPhonePattern = '00000000[0-9][0-9]';
const demoPhoneCheck = `length(CAST(phone AS BLOB)) = 10 AND phone GLOB '${demoPhonePattern}'`;
const callbackReasons = ['appointment', 'staff', 'other'];
const callIntents = ['faq', 'availability', 'safety', 'other', 'booking', 'callback', 'staff'];
const aliasWord = /^(?:\p{L}\p{M}*\.|\p{L}[\p{L}\p{M}]*(?:['’-]\p{L}[\p{L}\p{M}]*)*)$/u;

const clinic = {
  name: 'Marina Dental Studio',
  address: '2nd Floor, Marina Demo Arcade, Lighthouse Link Lane, Mylapore, Chennai (fictional address)',
  phone: '0000000099',
  email: 'reception@marinadental.example',
  hours: 'Mon–Fri 10:00–18:00; Sat 10:00–14:00; Sun closed (IST)',
  timezone: 'Asia/Kolkata',
  appointmentPolicy: 'Book up to 30 calendar days ahead. Cancel in the demo or move to a free slot with the same dentist. Use a fictional alias and demo phone number.',
};
const faqs = [
  { id: 'hours', question: 'When is the clinic open?', answer: `${clinic.hours}. Individual dentists work different hours.` },
  { id: 'location', question: 'Where is the clinic?', answer: `${clinic.address}. This is a demo location, not a real clinic.` },
  { id: 'services', question: 'What services do you offer?', answer: 'The demo clinic offers dental check-ups, cleaning, fillings and orthodontic consultations.' },
  { id: 'fees', question: 'How much does a visit cost?', answer: 'Demo prices are ₹500 for a check-up, ₹800 for an orthodontic consultation and ₹1,200 for routine cleaning. No payments are taken.' },
  { id: 'policy', question: 'Can I cancel or move my visit?', answer: clinic.appointmentPolicy },
  { id: 'contact', question: 'How can I reach reception?', answer: `Request a demo callback or use ${clinic.phone} and ${clinic.email} as sample contact details. No real calls or messages are sent.` },
];

function weekly(weekdays, saturday) {
  return [[], weekdays, weekdays, weekdays, weekdays, weekdays, saturday];
}

const doctors = [
  {
    id: 'ananya-rajan', name: 'Dr. Ananya Rajan', specialty: 'General and Preventive Dentistry', durationMinutes: 30,
    schedule: weekly([['10:00', '13:00'], ['14:00', '18:00']], [['10:00', '14:00']]),
  },
  {
    id: 'arjun-iyer', name: 'Dr. Arjun Iyer', specialty: 'Orthodontics', durationMinutes: 45,
    schedule: weekly([['10:00', '13:00'], ['15:00', '18:00']], [['11:00', '14:00']]),
  },
];

const schema = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY CHECK(length(id) = 64 AND length(CAST(id AS BLOB)) = 64 AND id NOT GLOB '*[^0-9a-f]*'),
    expiresAt INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_expiry ON sessions(expiresAt);

  CREATE TABLE doctor_slots (
    doctorId TEXT NOT NULL,
    weekday INTEGER NOT NULL CHECK(weekday BETWEEN 0 AND 6),
    time TEXT NOT NULL,
    PRIMARY KEY (doctorId, weekday, time)
  ) STRICT;

  CREATE TABLE appointments (
    session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    doctorId TEXT NOT NULL,
    patientName TEXT NOT NULL,
    phone TEXT NOT NULL CHECK(${demoPhoneCheck}),
    date TEXT NOT NULL CHECK(length(date) = 10 AND date(date, '+0 days') IS date),
    time TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('booked', 'cancelled')),
    weekday INTEGER GENERATED ALWAYS AS (CAST(strftime('%w', date) AS INTEGER)) NOT NULL,
    PRIMARY KEY (session, id),
    FOREIGN KEY (doctorId, weekday, time) REFERENCES doctor_slots(doctorId, weekday, time)
  ) STRICT;
  CREATE UNIQUE INDEX booked_slot ON appointments(session, doctorId, date, time) WHERE status = 'booked';

  CREATE TABLE callbacks (
    session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    callerName TEXT NOT NULL,
    phone TEXT NOT NULL CHECK(${demoPhoneCheck}),
    reason TEXT NOT NULL CHECK(reason IN ('appointment', 'staff', 'other')),
    status TEXT NOT NULL CHECK(status IN ('pending', 'completed')),
    createdAt TEXT NOT NULL,
    PRIMARY KEY (session, id)
  ) STRICT;

  CREATE TABLE calls (
    session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    callerName TEXT NOT NULL,
    phone TEXT NOT NULL CHECK(${demoPhoneCheck}),
    intent TEXT NOT NULL CHECK(intent IN ('faq', 'availability', 'safety', 'other', 'booking', 'callback', 'staff')),
    status TEXT NOT NULL CHECK(status IN ('resolved', 'unresolved', 'redirected')),
    durationSeconds INTEGER NOT NULL CHECK(durationSeconds BETWEEN 0 AND ${maxDuration}),
    summary TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK(outcome IN ('unresolved', 'faq_answered', 'availability_provided', 'safety_redirect', 'booked', 'callback_queued')),
    callbackId TEXT,
    appointmentId TEXT,
    createdAt TEXT NOT NULL,
    CHECK ((outcome = 'booked') = (appointmentId IS NOT NULL)),
    CHECK ((outcome = 'callback_queued') = (callbackId IS NOT NULL)),
    PRIMARY KEY (session, id),
    UNIQUE (session, appointmentId),
    UNIQUE (session, callbackId),
    FOREIGN KEY (session, appointmentId) REFERENCES appointments(session, id) ON DELETE CASCADE,
    FOREIGN KEY (session, callbackId) REFERENCES callbacks(session, id) ON DELETE CASCADE
  ) STRICT;
`;

export class DataError extends Error {
  constructor(status, code, message, options) {
    super(message, options);
    this.name = 'DataError';
    this.status = status;
    this.code = code;
  }
}

function storageError(error) {
  if (error.code !== 'ERR_SQLITE_ERROR') return error;
  const sqliteCode = error.errcode & 0xff;
  if (sqliteCode === 5 || sqliteCode === 6) {
    return new DataError(503, 'store_busy', 'The demo datastore is busy. Try again shortly.', { cause: error });
  }
  return new DataError(500, 'store_error', 'The demo datastore could not finish the operation.', { cause: error });
}

function validSession(session) {
  return typeof session === 'string' && /^[a-f0-9]{64}$/.test(session);
}

function checkBody(body, ...keys) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(body)) ||
      Object.keys(body).some((key) => !keys.includes(key))) {
    throw new DataError(400, 'invalid_body', 'Send only the supported fields.');
  }
}

function alias(value) {
  const name = typeof value === 'string' && value.length <= 240 ? value.normalize('NFC').replace(/^ +| +$/g, '') : '';
  if ([...name].length > 60 || !name.split(' ').every((word) => aliasWord.test(word))) {
    throw new DataError(400, 'invalid_alias', 'Use a fictional alias of up to 60 characters with letters and simple name punctuation.');
  }
  return name;
}

function demoPhone(phone) {
  if (typeof phone !== 'string' || !/^00000000[0-9]{2}$/.test(phone)) {
    throw new DataError(400, 'invalid_phone', 'Use a demo number from 0000000000 through 0000000099.');
  }
  return phone;
}

function duration(value) {
  if (!Number.isInteger(value) || value < 0 || value > maxDuration) {
    throw new DataError(400, 'invalid_duration', `Duration must be an integer from 0 to ${maxDuration} seconds.`);
  }
  return value;
}

function voiceDuration(body) {
  if (body.source !== undefined && body.source !== 'voice') {
    throw new DataError(400, 'invalid_source', 'Source must be voice or omitted.');
  }
  const seconds = body.durationSeconds === undefined ? 0 : duration(body.durationSeconds);
  return body.source === 'voice' ? seconds : null;
}

function getDoctor(doctorId) {
  const doctor = doctors.find(({ id }) => id === doctorId);
  if (!doctor) throw new DataError(404, 'doctor_not_found', 'Dentist not found.');
  return doctor;
}

function isoDate(day) {
  return new Date(day).toISOString().slice(0, 10);
}

function parseDate(date) {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const day = Date.parse(`${date}T00:00:00Z`);
    if (Number.isFinite(day) && isoDate(day) === date) return day;
  }
  throw new DataError(400, 'invalid_date', 'Use a valid date in YYYY-MM-DD format.');
}

function minutesOfDay(time) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

function formatTime(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function weekdayOf(day) {
  return new Date(day).getUTCDay();
}

function istDay(instant) {
  return Math.floor((instant + istOffsetMs) / dayMs) * dayMs;
}

function withinBookingWindow(day, instant) {
  const today = istDay(instant);
  return day >= today && day <= today + bookingDays * dayMs;
}

function slotInFuture(day, time, instant) {
  return day + minutesOfDay(time) * minuteMs - istOffsetMs > instant;
}

function publicDoctor({ schedule, ...doctor }) {
  const hours = (weekday) => schedule[weekday].map(([from, to]) => `${from}–${to}`).join(', ');
  return { ...doctor, hours: `Mon–Fri ${hours(1)}; Sat ${hours(6)}; Sun closed (IST)` };
}

const appointmentFields = 'id, doctorId, patientName, phone, date, time, status';
const callbackFields = 'id, callerName, phone, reason, status, createdAt';
const callFields = 'id, callerName, phone, intent, status, durationSeconds, summary, outcome, callbackId, createdAt';

function initialize(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version === 1) return;
  if (version !== 0) throw new DataError(500, 'store_version', 'The demo database version is not supported.');
  db.exec(schema);
  const insert = db.prepare('INSERT INTO doctor_slots (doctorId, weekday, time) VALUES (?, ?, ?)');
  for (const { id, schedule, durationMinutes } of doctors) {
    for (const [weekday, windows] of schedule.entries()) {
      for (const [from, to] of windows) {
        const end = minutesOfDay(to);
        for (let start = minutesOfDay(from); start + durationMinutes <= end; start += durationMinutes) {
          insert.run(id, weekday, formatTime(start));
        }
      }
    }
  }
  db.exec('PRAGMA user_version = 1');
}

function statementsFor(db) {
  return {
    activeSession: db.prepare('SELECT 1 FROM sessions WHERE id = ? AND expiresAt > ?'),
    purge: db.prepare('DELETE FROM sessions WHERE expiresAt <= ?'),
    addSession: db.prepare('INSERT INTO sessions (id, expiresAt) VALUES (?, ?) ON CONFLICT(id) DO NOTHING'),
    counts: Object.fromEntries(Object.keys(limits).map((table) => [table, db.prepare(`SELECT count(*) AS total FROM ${table} WHERE session = ?`)])),
    schedule: db.prepare('SELECT time FROM doctor_slots WHERE doctorId = ? AND weekday = ? ORDER BY time'),
    slot: db.prepare('SELECT 1 FROM doctor_slots WHERE doctorId = ? AND weekday = ? AND time = ?'),
    occupied: db.prepare("SELECT time FROM appointments WHERE session = ? AND doctorId = ? AND date = ? AND status = 'booked'"),
    slotOwner: db.prepare("SELECT id FROM appointments WHERE session = ? AND doctorId = ? AND date = ? AND time = ? AND status = 'booked'"),
    appointments: db.prepare(`SELECT ${appointmentFields} FROM appointments WHERE session = ? ORDER BY date, time, doctorId, id`),
    appointment: db.prepare(`SELECT ${appointmentFields} FROM appointments WHERE session = ? AND id = ?`),
    addAppointment: db.prepare(`INSERT INTO appointments (session, ${appointmentFields}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    changeAppointment: db.prepare(`UPDATE appointments SET date = ?, time = ?, status = ? WHERE session = ? AND id = ? RETURNING ${appointmentFields}`),
    callbacks: db.prepare(`SELECT ${callbackFields} FROM callbacks WHERE session = ? ORDER BY createdAt DESC, rowid DESC`),
    addCallback: db.prepare(`INSERT INTO callbacks (session, ${callbackFields}) VALUES (?, ?, ?, ?, ?, ?, ?)`),
    completeCallback: db.prepare(`UPDATE callbacks SET status = 'completed' WHERE session = ? AND id = ? RETURNING ${callbackFields}`),
    calls: db.prepare(`SELECT ${callFields} FROM calls WHERE session = ? ORDER BY createdAt DESC, rowid DESC`),
    addCall: db.prepare(`INSERT INTO calls (session, ${callFields}, appointmentId) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  };
}

function findFaq(id) {
  return faqs.find((faq) => faq.id === id);
}

function callResult(intent, faq) {
  if (intent === 'faq' && faq) {
    return { status: 'resolved', outcome: 'faq_answered', summary: `Shared the clinic FAQ on ${faq.id}.` };
  }
  if (intent === 'availability') {
    return { status: 'resolved', outcome: 'availability_provided', summary: 'Shared how to check available appointment slots.' };
  }
  if (intent === 'safety') {
    return { status: 'redirected', outcome: 'safety_redirect', summary: 'Redirected out of the demo for urgent help. No medical advice was recorded.' };
  }
  return { status: 'unresolved', outcome: 'unresolved', summary: 'The demo call ended without a completed action.' };
}

export function openStore(filename, { now = () => new Date() } = {}) {
  let db;
  let statements;

  function clock() {
    const instant = now().getTime();
    if (!Number.isFinite(instant)) throw new DataError(500, 'invalid_clock', 'The demo clock is invalid.');
    return instant;
  }

  function transaction(write, run) {
    try {
      db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
      try {
        const result = run();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    } catch (error) {
      throw storageError(error);
    }
  }

  try {
    db = new Database(filename, { enableForeignKeyConstraints: true });
    db.exec('PRAGMA busy_timeout = 2000; PRAGMA secure_delete = ON;');
    transaction(true, () => {
      initialize(db);
      statements = statementsFor(db);
      statements.purge.run(clock());
    });
  } catch (error) {
    db?.close();
    throw storageError(error);
  }

  function withSession(session, write, work) {
    if (!validSession(session)) throw new DataError(401, 'session_required', 'An active demo session is required.');
    return transaction(write, () => {
      const instant = clock();
      if (!statements.activeSession.get(session, instant)) {
        throw new DataError(401, 'session_required', 'An active demo session is required.');
      }
      return work(instant);
    });
  }

  function ensureCapacity(session, table) {
    if (statements.counts[table].get(session).total >= limits[table]) {
      throw new DataError(429, 'session_limit', 'This browser has reached its demo history limit.');
    }
  }

  function checkSlot(session, doctorId, date, time, instant, appointmentId) {
    const day = parseDate(date);
    if (typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      throw new DataError(400, 'invalid_time', 'Use a valid time in 24-hour HH:MM format.');
    }
    if (!withinBookingWindow(day, instant) || !slotInFuture(day, time, instant) ||
        !statements.slot.get(doctorId, weekdayOf(day), time)) {
      throw new DataError(400, 'invalid_slot', 'Choose a future slot in the dentist’s schedule within the next 30 days.');
    }
    const owner = statements.slotOwner.get(session, doctorId, date, time);
    if (owner && owner.id !== appointmentId) throw new DataError(409, 'slot_taken', 'This slot is already booked.');
  }

  function addAppointment(session, fields) {
    ensureCapacity(session, 'appointments');
    const { doctorId, patientName, phone, date, time, status } = fields;
    const id = randomUUID();
    statements.addAppointment.run(session, id, doctorId, patientName, phone, date, time, status);
    return { id, doctorId, patientName, phone, date, time, status };
  }

  function addCallback(session, { callerName, phone, reason }, instant) {
    ensureCapacity(session, 'callbacks');
    const id = randomUUID();
    const status = 'pending';
    const createdAt = new Date(instant).toISOString();
    statements.addCallback.run(session, id, callerName, phone, reason, status, createdAt);
    return { id, callerName, phone, reason, status, createdAt };
  }

  function addCall(session, details, instant, { callbackId = null, appointmentId = null } = {}) {
    ensureCapacity(session, 'calls');
    const { callerName, phone, intent, status, durationSeconds, summary, outcome } = details;
    const id = randomUUID();
    const createdAt = new Date(instant).toISOString();
    statements.addCall.run(session, id, callerName, phone, intent, status, durationSeconds, summary, outcome, callbackId, createdAt, appointmentId);
    return { id, callerName, phone, intent, status, durationSeconds, summary, outcome, callbackId, createdAt };
  }

  function logBooking(session, visit, seconds, instant) {
    addCall(session, {
      callerName: visit.patientName, phone: visit.phone, intent: 'booking', status: 'resolved', durationSeconds: seconds,
      outcome: 'booked', summary: 'Booked a demo dental visit.',
    }, instant, { appointmentId: visit.id });
  }

  function logCallback(session, callback, seconds, instant) {
    addCall(session, {
      callerName: callback.callerName, phone: callback.phone, intent: callback.reason === 'staff' ? 'staff' : 'callback',
      status: 'resolved', durationSeconds: seconds, outcome: 'callback_queued', summary: 'Queued a demo callback for reception.',
    }, instant, { callbackId: callback.id });
  }

  function seed(session, instant) {
    let nextOpenDay = istDay(instant) + dayMs;
    while (!doctors[0].schedule[weekdayOf(nextOpenDay)].length) nextOpenDay += dayMs;
    const date = isoDate(nextOpenDay);
    const [first, second] = doctors;
    const firstTimes = statements.schedule.all(first.id, weekdayOf(nextOpenDay));
    const secondTimes = statements.schedule.all(second.id, weekdayOf(nextOpenDay));
    const voice = addAppointment(session, { doctorId: first.id, patientName: 'Nila Demo', phone: '0000000007', date, time: firstTimes[2].time, status: 'booked' });
    addAppointment(session, { doctorId: second.id, patientName: 'Kavin Demo', phone: '0000000018', date, time: secondTimes[1].time, status: 'booked' });
    addAppointment(session, { doctorId: first.id, patientName: 'Tara Demo', phone: '0000000012', date, time: firstTimes[3].time, status: 'cancelled' });

    logBooking(session, voice, 42, instant - 80 * minuteMs);
    const task = addCallback(session, { callerName: 'Maya Demo', phone: '0000000026', reason: 'staff' }, instant - 45 * minuteMs);
    logCallback(session, task, 31, instant - 45 * minuteMs);
    addCall(session, {
      callerName: 'Ravi Demo', phone: '0000000015', intent: 'faq', durationSeconds: 19, ...callResult('faq', findFaq('hours')),
    }, instant - 15 * minuteMs);
  }

  return {
    createSession(session) {
      if (!validSession(session)) throw new DataError(400, 'invalid_session', 'Expected a lowercase SHA-256 session digest.');
      transaction(true, () => {
        const instant = clock();
        statements.purge.run(instant);
        if (statements.addSession.run(session, instant + sessionLifetimeMs).changes) seed(session, instant);
      });
    },
    hasSession(session) {
      try {
        return validSession(session) && Boolean(statements.activeSession.get(session, clock()));
      } catch (error) {
        throw storageError(error);
      }
    },
    overview(session) {
      return withSession(session, false, () => ({
        clinic: { ...clinic, faqs: faqs.map((faq) => ({ ...faq })) },
        doctors: doctors.map(publicDoctor),
        appointments: statements.appointments.all(session).map((row) => ({ ...row })),
        calls: statements.calls.all(session).map((row) => ({ ...row })),
        callbacks: statements.callbacks.all(session).map((row) => ({ ...row })),
      }));
    },
    availability(session, body) {
      return withSession(session, false, (instant) => {
        checkBody(body, 'doctorId', 'date');
        const { id: doctorId } = getDoctor(body.doctorId);
        const { date } = body;
        const day = parseDate(date);
        if (!withinBookingWindow(day, instant)) return { doctorId, date, slots: [] };
        const taken = new Set(statements.occupied.all(session, doctorId, date).map(({ time }) => time));
        const slots = statements.schedule.all(doctorId, weekdayOf(day)).map(({ time }) => time)
          .filter((time) => !taken.has(time) && slotInFuture(day, time, instant));
        return { doctorId, date, slots };
      });
    },
    book(session, body) {
      return withSession(session, true, (instant) => {
        checkBody(body, 'doctorId', 'date', 'time', 'patientName', 'phone', 'source', 'durationSeconds');
        const { id: doctorId } = getDoctor(body.doctorId);
        const { date, time } = body;
        const patientName = alias(body.patientName);
        const phone = demoPhone(body.phone);
        const seconds = voiceDuration(body);
        checkSlot(session, doctorId, date, time, instant);
        const visit = addAppointment(session, { doctorId, patientName, phone, date, time, status: 'booked' });
        if (seconds !== null) logBooking(session, visit, seconds, instant);
        return visit;
      });
    },
    changeAppointment(session, id, body) {
      return withSession(session, true, (instant) => {
        checkBody(body, 'status', 'date', 'time');
        const visit = typeof id === 'string' && id.length === 36 && statements.appointment.get(session, id);
        if (!visit) throw new DataError(404, 'appointment_not_found', 'Appointment not found.');
        if (Object.hasOwn(body, 'status')) {
          if (body.status !== 'cancelled' || Object.keys(body).length !== 1) {
            throw new DataError(400, 'invalid_body', 'Cancel an appointment or give a new date and time, not both.');
          }
          return { ...statements.changeAppointment.get(visit.date, visit.time, 'cancelled', session, id) };
        }
        if (visit.status === 'cancelled') throw new DataError(409, 'appointment_cancelled', 'A cancelled appointment cannot be moved.');
        checkSlot(session, visit.doctorId, body.date, body.time, instant, id);
        return { ...statements.changeAppointment.get(body.date, body.time, 'booked', session, id) };
      });
    },
    createCallback(session, body) {
      return withSession(session, true, (instant) => {
        checkBody(body, 'callerName', 'phone', 'reason', 'source', 'durationSeconds');
        const { reason } = body;
        if (!callbackReasons.includes(reason)) throw new DataError(400, 'invalid_reason', 'Choose appointment, staff or other.');
        const seconds = voiceDuration(body);
        const task = addCallback(session, { callerName: alias(body.callerName), phone: demoPhone(body.phone), reason }, instant);
        if (seconds !== null) logCallback(session, task, seconds, instant);
        return task;
      });
    },
    completeCallback(session, id, body) {
      return withSession(session, true, () => {
        checkBody(body, 'status');
        if (body.status !== 'completed') throw new DataError(400, 'invalid_status', 'Callback status must be completed.');
        const task = typeof id === 'string' && id.length === 36 && statements.completeCallback.get(session, id);
        if (!task) throw new DataError(404, 'callback_not_found', 'Callback not found.');
        return { ...task };
      });
    },
    recordCall(session, body) {
      return withSession(session, true, (instant) => {
        checkBody(body, 'intent', 'durationSeconds', 'faqId');
        const { intent, faqId } = body;
        if (!callIntents.includes(intent)) throw new DataError(400, 'invalid_intent', 'Choose a supported call intent.');
        const faq = faqId === undefined ? undefined : findFaq(faqId);
        if (faqId !== undefined && (intent !== 'faq' || !faq)) {
          throw new DataError(400, 'invalid_faq', 'Choose a clinic FAQ only for an FAQ call.');
        }
        return addCall(session, {
          callerName: 'Anonymous demo caller', phone: '0000000000', intent,
          durationSeconds: duration(body.durationSeconds), ...callResult(intent, faq),
        }, instant);
      });
    },
    close() {
      if (db.isOpen) db.close();
    },
  };
}
