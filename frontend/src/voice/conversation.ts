import { VoiceApiError } from './voiceApi';
import type { CallbackReason, Doctor, Overview, VoiceApi } from './voiceApi';
import {
  answerFaq, dateInRequest, demoPhone, displayDay, fictionalAlias, findDoctor, isClinicalIntent,
  isSeriousIntent, istDay, normalize, parseDate, parseSlot, SAFETY_REPLY,
} from './voiceInputs';

type TaskDetails = { kind: 'booking'; doctor: Doctor; date: string; time: string } | { kind: 'callback'; reason: CallbackReason };
type Flow =
  | { step: 'idle' | 'safety' }
  | { step: 'doctor'; kind: 'availability' | 'booking'; started: number }
  | { step: 'date'; kind: 'availability' | 'booking'; started: number; doctor: Doctor }
  | { step: 'slot'; started: number; doctor: Doctor; date: string; slots: string[] }
  | { step: 'alias'; started: number; details: TaskDetails }
  | { step: 'phone'; started: number; details: TaskDetails; alias: string }
  | { step: 'confirm'; started: number; details: TaskDetails; alias: string; phone: string };

export type VoiceMessage = { id: number; speaker: 'visitor' | 'receptionist'; text: string; safety?: boolean };
export type VoiceSnapshot = {
  messages: VoiceMessage[];
  flow: Flow;
  overview: Overview | null;
  directory: 'loading' | 'ready' | 'error';
  pending: 'availability' | 'booking' | 'callback' | null;
};

export const DEMO_ALIAS = 'Sample Guest';
export const DEMO_PHONE = '0000000007';
const idle: Flow = { step: 'idle' };
const greeting = 'Hello, I’m the automated receptionist for the medicall browser demo. I can answer clinic questions, check appointment times, or help with a demo booking or callback. I can’t diagnose or give medical advice.';
const help = 'Try asking about clinic hours, address, fees, services, contact, or appointment policy. You can also say “check availability”, “book an appointment”, or “talk to staff”.';
const dateQuestion = 'What date should I check? Say “today”, “tomorrow”, or enter a date as YYYY-MM-DD. All dates and times are in IST.';
const aliasQuestion = `What fictional name should I use? You can use ${DEMO_ALIAS}.`;
const phoneQuestion = `What demo phone number should I use? Use ${DEMO_PHONE} or another number from 0000000000 through 0000000099. Never use a real number.`;
const directoryUnavailable = 'I can’t access the clinic directory right now. Retry the directory or try a demo staff callback.';
const callbackIntent = /\b(?:call(?:\s+me)?\s+back|callbacks?|staff|receptionist|human|real person|transfer|someone call|(?:talk|speak) (?:to|with) someone)\b/;
const availabilityIntent = /\b(?:availab\w*|slots?|openings|when (?:can i|could i) (?:see|visit)|free (?:today|tomorrow|at|on))\b/;
const bookingIntent = /\b(?:book(?:ing)?|schedul(?:e|ing)|make (?:an? )?appointment|reserve (?:a )?(?:visit|slot))\b|^appointments?$/;

export function createVoiceConversation(api: VoiceApi, clock = () => new Date()) {
  let nextMessageId = 0;
  const message = (speaker: VoiceMessage['speaker'], text: string, safety = false): VoiceMessage =>
    ({ id: nextMessageId++, speaker, text, safety });
  let snapshot: VoiceSnapshot = {
    messages: [message('receptionist', greeting)], flow: idle, overview: null, directory: 'loading', pending: null,
  };
  const listeners = new Set<() => void>();
  let directoryRequest: AbortController | null = null;
  let operation: AbortController | null = null;

  function update(patch: Partial<VoiceSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  }

  function reply(text: string, flow = snapshot.flow, pending = snapshot.pending) {
    update({ flow, pending, messages: [...snapshot.messages, message('receptionist', text, flow.step === 'safety')] });
  }

  function duration(started: number) {
    return Math.min(3600, Math.max(1, Math.floor((clock().getTime() - started) / 1000)));
  }

  function log(payload: Parameters<VoiceApi['log']>[0]) {
    void api.log(payload).catch(() => undefined);
  }

  function abandonOperation() {
    const previous = operation;
    operation = null;
    previous?.abort();
  }

  function cancelMutationGuard() {
    return snapshot.pending === 'booking' || snapshot.pending === 'callback';
  }

  async function load() {
    if (snapshot.directory === 'ready' || directoryRequest) return;
    const controller = new AbortController();
    directoryRequest = controller;
    update({ directory: 'loading' });
    try {
      const overview = await api.overview(controller.signal);
      if (directoryRequest === controller) update({ directory: 'ready', overview });
    } catch {
      if (directoryRequest === controller) update({ directory: 'error' });
    } finally {
      if (directoryRequest === controller) directoryRequest = null;
    }
  }

  function askDoctor(kind: 'availability' | 'booking', started: number, doctors: Doctor[]) {
    reply(`Which doctor? ${doctors.map(({ name, specialty }) => specialty ? `${name} (${specialty})` : name).join('; ')}.`,
      { step: 'doctor', kind, started });
  }

  async function lookup(flow: Extract<Flow, { step: 'date' }>, date: string) {
    const controller = new AbortController();
    operation = controller;
    update({ pending: 'availability', flow });
    const { doctor, kind, started } = flow;
    let slots: string[];
    try {
      slots = await api.availability(doctor.id, date, controller.signal);
    } catch {
      if (operation !== controller) return;
      operation = null;
      reply(`I couldn’t check availability. ${dateQuestion}`, flow, null);
      return;
    }
    if (operation !== controller) return;
    operation = null;
    const details = `${doctor.name} · ${displayDay(date)}`;
    if (!slots.length) {
      reply(`No demo slots were returned for ${details}. What other date should I check?`, flow, null);
    } else if (kind === 'booking') {
      reply(`${details}: ${slots.join(', ')} IST. Which of these times would you like?`,
        { step: 'slot', started, doctor, date, slots }, null);
    } else {
      reply(`${details}: ${slots.join(', ')} IST. No appointment has been booked.`, idle, null);
    }
    if (kind === 'availability') log({ intent: 'availability', durationSeconds: duration(started) });
  }

  async function save(flow: Extract<Flow, { step: 'confirm' }>) {
    const { alias, details, phone, started } = flow;
    if (details.kind === 'booking' && details.date < istDay(clock())) {
      reply(`That date has passed in IST. ${dateQuestion}`, { step: 'date', kind: 'booking', started, doctor: details.doctor });
      return;
    }
    const controller = new AbortController();
    operation = controller;
    update({ pending: details.kind });
    const outcome = { phone, source: 'voice' as const, durationSeconds: duration(started) };
    try {
      const id = details.kind === 'booking'
        ? await api.appointment({ ...outcome, doctorId: details.doctor.id, date: details.date, time: details.time, patientName: alias }, controller.signal)
        : await api.callback({ ...outcome, callerName: alias, reason: details.reason }, controller.signal);
      if (operation !== controller) return;
      operation = null;
      if (details.kind === 'booking') {
        reply(`Demo booking saved: ${details.doctor.name}, ${displayDay(details.date)} at ${details.time} IST. Reference: ${id}. No real appointment was made.`, idle, null);
      } else {
        reply(`Demo callback request saved. Reference: ${id}. No one will call or transfer you from this demo.`, idle, null);
      }
    } catch (error) {
      if (operation !== controller) return;
      operation = null;
      if (details.kind === 'booking' && error instanceof VoiceApiError &&
          (error.status === 409 || /(?:SLOT|AVAILABILITY)/i.test(error.code))) {
        reply(`That slot is no longer available. ${dateQuestion}`, { step: 'date', kind: 'booking', started, doctor: details.doctor }, null);
      } else if (error instanceof VoiceApiError && (error.status === 400 || error.status === 422)) {
        reply(`The demo server didn’t accept that ${details.kind}. Nothing was confirmed. Start a new request using the guide.`, idle, null);
      } else {
        reply(`I couldn’t verify whether that ${details.kind} was saved. Check the demo dashboard before trying again.`, idle, null);
      }
    }
  }

  async function fromIdle(input: string, clean: string, started: number) {
    const faq = answerFaq(clean, snapshot.overview);
    const isCallback = callbackIntent.test(clean);
    const isAvailability = availabilityIntent.test(clean);
    const isBooking = bookingIntent.test(clean);
    if (faq?.id && snapshot.overview?.clinic.faqs.some((item) =>
      item.id === faq.id && (clean === normalize(item.id) || clean === normalize(item.question)))) {
      reply(faq.text);
      log({ intent: 'faq', faqId: faq.id, durationSeconds: duration(started) });
    } else if (isCallback && (!faq || /\b(?:callbacks?|call(?: me)? back|transfer|talk|speak|human)\b/.test(clean))) {
      const reason = /\b(?:staff|receptionist|human|transfer|real person)\b/.test(clean) ? 'staff'
        : /\b(?:appointments?|book(?:ing)?|slots?)\b/.test(clean) ? 'appointment' : 'other';
      reply(`I can save a demo callback request; there’s no live transfer and nobody will call. ${aliasQuestion}`,
        { step: 'alias', started, details: { kind: 'callback', reason } });
    } else if (faq && !isAvailability) {
      reply(faq.text);
      log({ intent: 'faq', durationSeconds: duration(started), ...(faq.id ? { faqId: faq.id } : {}) });
    } else if (isAvailability || isBooking) {
      if (!snapshot.overview) {
        reply(snapshot.directory === 'loading' ? 'The clinic directory is loading. Please try again in a moment.' : directoryUnavailable);
        return;
      }
      const { doctors } = snapshot.overview;
      if (!doctors.length) {
        reply('The directory doesn’t list any doctors to check right now. You can try a demo staff callback.');
        return;
      }
      const kind = isBooking ? 'booking' : 'availability';
      const doctor = kind === 'availability' ? findDoctor(input, doctors, true) : undefined;
      if (!doctor) {
        askDoctor(kind, started, doctors);
        return;
      }
      const flow: Extract<Flow, { step: 'date' }> = { step: 'date', kind, started, doctor };
      const date = dateInRequest(input, clock());
      if (date) await lookup(flow, date);
      else reply(dateQuestion, flow);
    } else if (!snapshot.overview) {
      reply(snapshot.directory === 'loading' ? `The clinic directory is loading. ${help}` : directoryUnavailable);
    } else {
      reply(help);
    }
  }

  async function send(input: string) {
    const text = input.trim().slice(0, 500);
    if (!text || snapshot.flow.step === 'safety') return;
    const clean = normalize(text);
    const flow = snapshot.flow;
    const started = 'started' in flow ? flow.started : clock().getTime();
    update({ messages: [...snapshot.messages, message('visitor', text)] });
    if (isSeriousIntent(clean)) {
      abandonOperation();
      reply(SAFETY_REPLY, { step: 'safety' }, null);
      log({ intent: 'safety', durationSeconds: duration(started) });
      return;
    }

    if (/^(?:cancel|cancel demo|start over|never mind|nevermind|stop)(?: please)?$/.test(clean) ||
        (flow.step === 'confirm' && /^(?:no|do not confirm|don t confirm|dont confirm)$/.test(clean))) {
      if (cancelMutationGuard()) {
        reply('The confirmed request has already been submitted. Wait for the result or check the demo dashboard.');
      } else {
        abandonOperation();
        reply(flow.step === 'idle' ? 'There’s no demo request in progress.' : 'I’ve stopped this demo request. No booking or callback was submitted.', idle, null);
      }
      return;
    }
    if (isClinicalIntent(clean)) {
      reply('I can’t assess symptoms, diagnose, or give medical advice. This demo only handles clinic information and scheduling.');
      return;
    }
    if (snapshot.pending) {
      reply(snapshot.pending === 'availability' ? 'I’m still checking the demo schedule.' : 'I’m waiting for the demo server to confirm the save.');
      return;
    }

    switch (flow.step) {
      case 'idle':
        await fromIdle(text, clean, started);
        break;
      case 'doctor': {
        const doctors = snapshot.overview?.doctors ?? [];
        const doctor = findDoctor(text, doctors);
        if (!doctor) askDoctor(flow.kind, started, doctors);
        else reply(`${doctor.name}. ${dateQuestion}`, { ...flow, step: 'date', doctor });
        break;
      }
      case 'date': {
        const date = parseDate(text, clock());
        if (date) await lookup(flow, date);
        else reply(`I need a valid date that isn’t in the past. ${dateQuestion}`);
        break;
      }
      case 'slot': {
        if (/^(?:change|another|different) date$/.test(clean)) {
          reply(dateQuestion, { step: 'date', kind: 'booking', started, doctor: flow.doctor });
          break;
        }
        const time = parseSlot(text, flow.slots);
        if (!time) reply(`Please pick one of the returned times: ${flow.slots.join(', ')} IST, or say “change date”.`);
        else reply(aliasQuestion, { step: 'alias', started, details: { kind: 'booking', doctor: flow.doctor, date: flow.date, time } });
        break;
      }
      case 'alias': {
        const alias = fictionalAlias(text);
        if (!alias) reply(aliasQuestion);
        else reply(phoneQuestion, { ...flow, step: 'phone', alias });
        break;
      }
      case 'phone': {
        const phone = demoPhone(text);
        if (!phone) {
          reply(phoneQuestion);
          break;
        }
        const { details, alias } = flow;
        const review = details.kind === 'booking'
          ? `${details.doctor.name}, ${displayDay(details.date)} at ${details.time} IST, for ${alias}, ${phone}.`
          : `${alias}, ${phone}. This only saves a request; no one will call.`;
        reply(`Review your demo ${details.kind}: ${review} Say “confirm ${details.kind}” to save, or “cancel” to discard.`,
          { ...flow, step: 'confirm', phone });
        break;
      }
      case 'confirm': {
        const allowed = flow.details.kind === 'booking' ? /^(?:yes )?confirm(?: (?:booking|appointment))?$/ : /^(?:yes )?confirm(?: callback)?$/;
        if (allowed.test(clean)) await save(flow);
        else reply(`Nothing has been saved. Say “confirm ${flow.details.kind}” to save the reviewed details, or “cancel” to discard.`);
        break;
      }
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snapshot,
    load,
    send,
    reset() {
      if (cancelMutationGuard()) return;
      abandonOperation();
      update({ flow: idle, messages: [message('receptionist', greeting)], pending: null });
    },
    stop() {
      const previous = directoryRequest;
      directoryRequest = null;
      previous?.abort();
      abandonOperation();
    },
  };
}
