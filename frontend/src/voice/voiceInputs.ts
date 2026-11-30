import type { Doctor, Overview } from './voiceApi';

export const SAFETY_REPLY = 'Please contact your local emergency services now. Do not wait for this demo or a callback. I can’t assess symptoms or give medical advice. This demo conversation has stopped.';
const seriousPatterns = [
  /\b(?:emergenc(?:y|ies)|urgent(?:ly)?|ambulance|life threatening|heart attack|cardiac arrest|chest (?:pain|pressure|tightness)|(?:pain|pressure|tightness) in (?:my |the )?chest)\b/,
  /\b(?:(?:can\s*not|cant|can t|can barely|unable to|hard to|struggling to) (?:breathe|breath)|(?:trouble|difficulty|hard time|struggling with|problems?) breath(?:ing)?|short(?:ness)? of breath|not breathing|gasping for air|throat (?:is )?closing|chok(?:e|ed|ing))\b/,
  /\b(?:unconscious|unresponsive|not responding|wont wake up|won t wake up|pass(?:ed|ing)? out|faint(?:ed|ing)?|seizures?|strokes?|slurred speech|sudden weakness)\b/,
  /\b(?:severe (?:pain|allergic reaction|symptoms|injury|headache|burns?)|(?:severe|heavy|uncontrolled) bleed(?:ing)?|bleeding (?:won t stop|wont stop|a lot|heavily|badly|profusely)|(?:won t|wont|can t|cant|cannot) stop bleeding|overdos(?:e|ed|ing)|poison(?:ed|ing)?|anaphylaxis)\b/,
  /\b(?:suicid\w*|self harm|(?:kill|hurt) (?:myself|himself|herself|themselves|yourself)|end my life|want to die)\b/,
];
const clinicalIntent = /\b(?:diagnos\w*|medical advice|symptoms?|dosage|side effects?|prescri(?:be|ption)|should i take|what (?:medicine|medication|drug)|what (?:should|can) i (?:do|take) (?:for|about)|do i have|how (?:do i|to) treat|i (?:have|feel) (?:a )?(?:fever|sick|dizzy|pain|nauseous|nausea|toothache|swollen gums)|my (?:tooth|teeth|gums|jaw) (?:hurts?|aches?|is sore|are sore))\b/;

export function normalize(input: string) {
  return input.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function isSeriousIntent(input: string) {
  return seriousPatterns.some((pattern) => pattern.test(input));
}

export function isClinicalIntent(input: string) {
  return clinicalIntent.test(input);
}

const dateParts = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});
const dateLabel = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'UTC', weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
});

export function istDay(now: Date, offset = 0) {
  const parts = dateParts.formatToParts(now);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
  return new Date(Date.UTC(part('year'), part('month') - 1, part('day') + offset)).toISOString().slice(0, 10);
}

export function displayDay(date: string) {
  return dateLabel.format(new Date(`${date}T00:00:00Z`));
}

const months = [
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
];
const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/;
const monthFirst = /^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?$/;

export function parseDate(input: string, now: Date): string | undefined {
  const clean = input.toLowerCase().trim().replace(/^on\s+|[.!?]+$/g, '');
  const today = istDay(now);
  if (clean === 'today') return today;
  if (clean === 'tomorrow') return istDay(now, 1);
  if (clean === 'day after tomorrow' || clean === 'the day after tomorrow') return istDay(now, 2);
  let date = clean;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const first = dayFirst.exec(clean.replace(/,/g, ''));
    const second = monthFirst.exec(clean.replace(/,/g, ''));
    const day = first?.[1] ?? second?.[2];
    const monthName = first?.[2] ?? second?.[1];
    if (!day || !monthName) return;
    const month = months.findIndex((name) => name === monthName || name.slice(0, 3) === monthName) + 1;
    if (!month) return;
    const year = first?.[3] ?? second?.[3];
    const suffix = `-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
    date = `${year ?? today.slice(0, 4)}${suffix}`;
    if (!year && date < today) date = `${Number(today.slice(0, 4)) + 1}${suffix}`;
  }
  if (date < today) return;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date) return date;
}

export function dateInRequest(input: string, now: Date) {
  const match = /\b(\d{4}-\d{2}-\d{2}|(?:the )?day after tomorrow|today|tomorrow)\b/i.exec(input);
  return match?.[1] ? parseDate(match[1], now) : undefined;
}

export function parseSlot(input: string, slots: string[]) {
  const clean = input.toLowerCase().trim().replace(/^at\s+|\bist\b|[.?!]/g, '').replace(/\s+/g, '');
  const match = /^(\d{1,2})(?::([0-5]\d))?(am|pm)?$/.exec(clean);
  if (!match || (!match[2] && !match[3])) return;
  let hour = Number(match[1]);
  if (match[3]) {
    if (hour < 1 || hour > 12) return;
    hour = hour % 12 + (match[3] === 'pm' ? 12 : 0);
  }
  const slot = `${String(hour).padStart(2, '0')}:${match[2] ?? '00'}`;
  if (slots.includes(slot)) return slot;
}

export function demoPhone(input: string) {
  const clean = input.trim().replace(/[\s-]/g, '');
  if (/^00000000\d{2}$/.test(clean)) return clean;
}

export function fictionalAlias(input: string) {
  const clean = input.trim().replace(/^(?:my name is|the name is|use)\s+/i, '').replace(/[.!?]+$/, '').trim().replace(/\s+/g, ' ');
  if (clean.length >= 2 && clean.length <= 40 && /^(?:\p{L}[\p{L}\p{M}'’-]*)(?: \p{L}[\p{L}\p{M}'’-]*){0,3}$/u.test(clean) &&
      !/\b(?:yes|no|confirm|help|book|callback|staff|today|tomorrow|appointment)\b/.test(normalize(clean))) return clean;
}

export function findDoctor(input: string, doctors: Doctor[], inRequest = false) {
  const normalized = normalize(input);
  const clean = normalized.replace(/^dr |^doctor /, '');
  const names = (doctor: Doctor) => normalize(doctor.name).replace(/^dr |^doctor /, '');
  const exact = doctors.filter((doctor) => clean === normalize(doctor.id) || clean === names(doctor));
  if (exact.length) return exact.length === 1 ? exact[0] : undefined;
  const includes = (whole: string, part: string) => ` ${whole} `.includes(` ${part} `);
  const full = doctors.filter((doctor) => inRequest && includes(clean, names(doctor)));
  if (full.length) return full.length === 1 ? full[0] : undefined;
  if (inRequest) {
    const abbreviated = doctors.filter((doctor) => names(doctor).split(' ').some((word) =>
      word.length >= 3 && (includes(normalized, `dr ${word}`) || includes(normalized, `doctor ${word}`))));
    return abbreviated.length === 1 ? abbreviated[0] : undefined;
  }
  const partial = doctors.filter((doctor) => clean.length >= 3 && (includes(names(doctor), clean) || clean === normalize(doctor.specialty)));
  return partial.length === 1 ? partial[0] : undefined;
}

const faqTopics = {
  hours: /\b(?:hours|opening|open(?:s|ed)?|clos(?:e|es|ed|ing)|timings|working time|business time)\b/,
  address: /\b(?:address|location|located|directions|where (?:is|are|can i find)|where to find|how (?:can i get|do i get|to get))\b/,
  fees: /\b(?:fees?|costs?|pric(?:e|es|ing)|charges?|how much|rates?)\b/,
  services: /\b(?:services?|special(?:ties|ities|isms)|departments?|treatments offered|what (?:do you|does the clinic) offer|doctors)\b/,
  contact: /\b(?:contact|email|phone number|telephone|call (?:the clinic|reception)|reach (?:you|the clinic|the office|reception))\b/,
  policy: /\b(?:polic(?:y|ies)|reschedul\w*|cancel(?:lation|lations)? (?:my |an )?(?:booking|appointment)|cancellations?|late (?:arrival|for)|arrive|walk ins?|walkins?|bring to)\b/,
};
type Topic = keyof typeof faqTopics;

function faqTopic(input: string) {
  return (Object.keys(faqTopics) as Topic[]).find((topic) => faqTopics[topic].test(input));
}

function displayHours(hours: unknown): string {
  if (typeof hours === 'string') return hours.trim();
  if (Array.isArray(hours)) return hours.map(displayHours).filter(Boolean).join('; ');
  if (hours && typeof hours === 'object') {
    const values = Object.entries(hours);
    const open = values.find(([key]) => /^(?:open|start|from)$/.test(key))?.[1];
    const close = values.find(([key]) => /^(?:close|end|to)$/.test(key))?.[1];
    if (typeof open === 'string' && typeof close === 'string') return `${open}–${close}`;
    if (values.some(([key, value]) => key === 'closed' && value === true)) return 'closed';
    return values.flatMap(([key, value]) => {
      const label = displayHours(value);
      return label ? [`${key}: ${label}`] : [];
    }).join('; ');
  }
  return '';
}

export function answerFaq(input: string, overview: Overview | null): { text: string; id?: string } | undefined {
  const clinic = overview?.clinic;
  const exact = clinic?.faqs.find((item) => input === normalize(item.id) || input === normalize(item.question));
  if (exact) return { text: exact.answer, id: exact.id };
  const topic = faqTopic(input);
  if (!topic || !clinic) return;
  const faq = clinic.faqs.find((item) => faqTopic(normalize(item.id)) === topic || faqTopic(normalize(item.question)) === topic);
  if (faq) return { text: faq.answer, id: faq.id };
  const hours = displayHours(clinic.hours);
  const specialties = [...new Set((overview?.doctors ?? []).map((doctor) => doctor.specialty).filter(Boolean))];
  const contact = [clinic.phone && `Phone: ${clinic.phone}.`, clinic.email && `Email: ${clinic.email}.`].filter(Boolean).join(' ');
  const info = {
    hours: hours && `Clinic hours (IST): ${hours}.`,
    address: clinic.address && `Clinic address: ${clinic.address}.`,
    fees: '',
    services: specialties.length ? `The directory lists these specialties: ${specialties.join(', ')}.` : '',
    contact,
    policy: clinic.appointmentPolicy,
  }[topic];
  return { text: info || 'The demo directory doesn’t list that information. You can ask for the clinic contact or try a demo staff callback.' };
}
