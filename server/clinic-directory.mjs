import { createHash } from 'node:crypto';

const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const keyPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

function requireValue(valid) {
  if (!valid) throw new TypeError('Invalid clinic directory.');
}

function shape(value, keys) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
}

function text(value, maximum) {
  requireValue(typeof value === 'string' && value.trim().length > 0 && value.length <= maximum && !/[\u0000-\u001f\u007f]/u.test(value));
  return value.trim();
}

function keyId(value) {
  requireValue(typeof value === 'string' && keyPattern.test(value));
  return value;
}

function minutes(time) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

function clock(value) {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function weekly(value, minimum = 1) {
  requireValue(Array.isArray(value) && value.length === dayNames.length);
  return Array.from(value, (windows) => {
    requireValue(Array.isArray(windows) && windows.length <= 8);
    let previousEnd = -1;
    return Array.from(windows, (window) => {
      requireValue(Array.isArray(window) && window.length === 2);
      const [from, to] = window;
      requireValue(typeof from === 'string' && clockPattern.test(from) &&
        typeof to === 'string' && (clockPattern.test(to) || to === '24:00'));
      const start = minutes(from);
      const end = minutes(to);
      requireValue(start >= previousEnd && end - start >= minimum);
      previousEnd = end;
      return [start, end];
    });
  });
}

function hours(week) {
  const groups = [];
  let closedDays = 0;
  for (const [day, windows] of week.entries()) {
    if (!windows.length) { closedDays += 1; continue; }
    const time = windows.map(([from, to]) => `${clock(from)} to ${clock(to)}`).join(', ');
    const previous = groups.at(-1);
    if (previous?.time === time && previous.end === day - 1) previous.end = day;
    else groups.push({ start: day, end: day, time });
  }
  if (!groups.length) return 'Closed all week';
  const lines = groups.map(({ start, end, time }) => `${dayNames[start]}${start === end ? '' : ` to ${dayNames[end]}`} ${time}`);
  if (closedDays) lines.push('other days closed');
  return lines.join('; ');
}

function distinct(value, maximum, convert) {
  requireValue(Array.isArray(value) && value.length <= maximum);
  const items = Array.from(value, convert);
  requireValue(new Set(items.map(({ id }) => id)).size === items.length);
  return items;
}

export function buildClinicDirectory(workspaceKey, profile) {
  shape(profile, ['clinic', 'doctors']);
  shape(profile.clinic, ['name', 'address', 'phone', 'email', 'schedule', 'appointmentPolicy', 'faqs']);
  const { clinic } = profile;
  requireValue(typeof clinic.phone === 'string' && /^00000000[0-9]{2}$/u.test(clinic.phone));
  requireValue(typeof clinic.email === 'string' && clinic.email.length <= 160 && /^[a-z0-9._+-]+@[a-z0-9.-]+\.(example|test|invalid)$/iu.test(clinic.email));
  const clinicWeek = weekly(clinic.schedule);
  const faqs = distinct(clinic.faqs, 32, (faq) => {
    shape(faq, ['id', 'question', 'answer']);
    return { id: keyId(faq.id), question: text(faq.question, 180), answer: text(faq.answer, 800) };
  });
  const scope = createHash('sha256').update('medicall:clinic-directory:v1\0').update(keyId(workspaceKey)).digest('hex');
  const doctors = distinct(profile.doctors, 32, (doctor) => {
    shape(doctor, ['id', 'name', 'specialty', 'durationMinutes', 'schedule']);
    const { durationMinutes } = doctor;
    requireValue(Number.isInteger(durationMinutes) && durationMinutes >= 5 && durationMinutes <= 240);
    const week = weekly(doctor.schedule, durationMinutes);
    requireValue(week.some((windows) => windows.length) && week.every((windows, day) => windows.every(([from, to]) =>
      clinicWeek[day].some(([open, close]) => from >= open && to <= close))));
    const prefix = `staff:${scope}:${keyId(doctor.id)}:`;
    const slots = week.map((windows) => windows.flatMap(([from, to]) =>
      Array.from({ length: Math.floor((to - from) / durationMinutes) }, (_, offset) => clock(from + offset * durationMinutes))));
    return {
      id: `${prefix}${durationMinutes}`, prefix, slots, windows: week, durationMinutes, hours: hours(week),
      name: text(doctor.name, 120), specialty: text(doctor.specialty, 120),
    };
  });
  return {
    clinic: {
      name: text(clinic.name, 120), address: text(clinic.address, 240), phone: clinic.phone, email: clinic.email,
      timezone: 'Asia/Kolkata', hours: hours(clinicWeek), appointmentPolicy: text(clinic.appointmentPolicy, 800),
    },
    doctors, faqs,
  };
}
