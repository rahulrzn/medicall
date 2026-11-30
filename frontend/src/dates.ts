import type { Appointment } from './api';

const timezone = 'Asia/Kolkata';
const clinicClock = new Intl.DateTimeFormat('en-IN', {
  timeZone: timezone,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const dateLabel = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
});
const dateLongLabel = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long',
});
const dateTileMonth = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'short' });
const timestampLabel = new Intl.DateTimeFormat('en-IN', {
  timeZone: timezone, day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function clinicNow(now = new Date()) {
  const parts = Object.fromEntries(clinicClock.formatToParts(now).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function formatDate(date: string, long = false) {
  const value = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(value.valueOf())) return date;
  return (long ? dateLongLabel : dateLabel).format(value);
}

export function formatMonth(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(value.valueOf()) ? dateTileMonth.format(value) : '';
}

export function formatTimestamp(timestamp: string) {
  const value = new Date(timestamp);
  return Number.isFinite(value.valueOf()) ? `${timestampLabel.format(value)} IST` : 'Time not recorded';
}

export function formatDuration(seconds: number | null) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return 'Duration not recorded';
  const whole = Math.floor(seconds);
  return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m ${whole % 60}s`;
}

export function humanize(value: string) {
  const words = value?.trim().replace(/[_-]+/g, ' ') || '';
  if (words.toLowerCase() === 'faq') return 'FAQ';
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Not recorded';
}

export function compareAppointments(first: Appointment, second: Appointment) {
  return `${first.date}T${first.time}`.localeCompare(`${second.date}T${second.time}`);
}

export function newestFirst<Item extends { createdAt: string }>(items: Item[]) {
  return [...items].sort((first, second) => Date.parse(second.createdAt) - Date.parse(first.createdAt));
}
