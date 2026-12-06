import { VoiceApiError } from './voiceApi';
import type { CallbackReason, Doctor, Overview, ReviewReference, ReviewRequest, VoiceApi } from './voiceApi';
import {
  answerFaq, dateInRequest, demoPhone, displayDay, fictionalAlias, findDoctor, isClinicalIntent,
  isSeriousIntent, normalize, parseDate, parseSlot, SAFETY_REPLY,
} from './voiceInputs';

type TaskDetails = { kind: 'booking'; doctor: Doctor; date: string; time: string } | { kind: 'callback'; reason: CallbackReason };
type Flow =
  | { step: 'idle' | 'safety' }
  | { step: 'doctor'; kind: 'availability' | 'booking'; started: number }
  | { step: 'date'; kind: 'availability' | 'booking'; started: number; doctor: Doctor }
  | { step: 'slot'; started: number; doctor: Doctor; date: string; slots: string[] }
  | { step: 'alias'; started: number; details: TaskDetails }
  | { step: 'phone'; started: number; details: TaskDetails; alias: string }
  | { step: 'confirm'; started: number; details: TaskDetails; review: ReviewReference; attemptDuration?: number };

export type VoiceMessage = { id: number; speaker: 'visitor' | 'receptionist'; text: string; safety?: boolean };
export type VoiceSnapshot = {
  messages: VoiceMessage[];
  flow: Flow;
  overview: Overview | null;
  directory: 'loading' | 'ready' | 'error';
  pending: 'availability' | 'review' | 'booking' | 'callback' | 'assistant' | null;
  aiEnabled: boolean;
  bookingCode: string | null;
};

export const DEMO_ALIAS = 'Sample Guest';
export const DEMO_PHONE = '0000000007';
const idle: Flow = { step: 'idle' };
const greeting = 'Hello, I’m the automated receptionist for the medicall browser demo. I can answer clinic questions, check appointment times, or help with a demo booking or callback. I can’t diagnose or give medical advice.';
const help = 'Try asking about clinic hours, address, fees, services, contact, or appointment policy. You can also say “check availability”, “book an appointment”, or “talk to staff”.';
const noClinicalAdvice = 'I can’t assess symptoms, diagnose, or give medical advice. This demo only handles clinic information and scheduling.';
const dateQuestion = 'What date should I check? Say “today”, “tomorrow”, or enter a date as YYYY-MM-DD. All dates and times are in IST.';
const aliasQuestion = `What fictional name should I use? You can use ${DEMO_ALIAS}.`;
const phoneQuestion = `What demo phone number should I use? Use ${DEMO_PHONE} or another number from 0000000000 through 0000000099. Never use a real number.`;
const callbackReasonLabels: Record<CallbackReason, string> = {
  appointment: 'Appointment help', staff: 'Speak with clinic staff', other: 'General request',
};
const directoryUnavailable = 'I can’t access the clinic directory right now. Retry the directory or try a demo staff callback.';
const callbackIntent = /\b(?:call(?:\s+me)?\s+back|callbacks?|staff|receptionist|human|real person|transfer|someone (?:call|(?:to )?get in touch)|(?:talk|speak) (?:to|with) someone)\b/;
const availabilityIntent = /\b(?:availab\w*|slots?|openings|when (?:can i|could i) (?:see|visit)|free (?:today|tomorrow|at|on))\b/;
const bookingIntent = /\b(?:book(?:ing)?|schedul(?:e|ing)|make (?:an? )?appointment|reserve (?:a )?(?:visit|slot))\b|^appointments?$/;
const manageVisitIntent = /\b(?:cancel|reschedule|rebook|move|change)(?:\s+\w+){0,5}\s+(?:appointments?|bookings?|visits?)\b|^(?:please )?reschedule(?: please)?$/;
const manageVisitReply = 'Open “Manage demo booking” and enter your code from this browser. If you don’t have a code, ask to talk to staff for a demo callback.';

export function createVoiceConversation(api: VoiceApi, clock = () => new Date()) {
  let nextMessageId = 0;
  const message = (speaker: VoiceMessage['speaker'], text: string, safety = false): VoiceMessage =>
    ({ id: nextMessageId++, speaker, text, safety });
  let snapshot: VoiceSnapshot = {
    messages: [message('receptionist', greeting)], flow: idle, overview: null, directory: 'loading', pending: null, aiEnabled: false, bookingCode: null,
  };
  const listeners = new Set<() => void>();
  let directoryRequest: AbortController | null = null;
  let operation: AbortController | null = null;
  let conversationId: string | null = null;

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

  function discardReview(flow: Flow) {
    if (flow.step === 'confirm' && flow.attemptDuration === undefined) {
      void api.discard(flow.review).catch(() => undefined);
    }
  }

  async function load(refresh = false) {
    if ((!refresh && snapshot.directory === 'ready') || directoryRequest) return;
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

  function slotConflict(error: unknown) {
    return error instanceof VoiceApiError && (error.status === 409 || /(?:SLOT|AVAILABILITY)/i.test(error.code));
  }

  async function prepareReview(flow: Extract<Flow, { step: 'phone' }>, phone: string) {
    const { details, started } = flow;
    const alias = flow.alias.normalize('NFC');
    const draft: ReviewRequest = details.kind === 'booking'
      ? { action: 'book_appointment', details: { doctorId: details.doctor.id, date: details.date, time: details.time, patientName: alias, phone } }
      : { action: 'create_callback', details: { callerName: alias, reason: details.reason, phone } };
    const controller = new AbortController();
    operation = controller;
    update({ pending: 'review' });
    try {
      const review = await api.propose(globalThis.crypto.randomUUID(), draft, controller.signal);
      if (operation !== controller) {
        void api.discard(review).catch(() => undefined);
        return;
      }
      operation = null;
      const readback = details.kind === 'booking'
        ? `${details.doctor.name}, ${displayDay(details.date)} at ${details.time} IST, for ${alias}, ${phone}.`
        : `${alias}, ${phone}. Reason: ${callbackReasonLabels[details.reason]}. This only saves a request; no one will call.`;
      reply(`Review your demo ${details.kind}: ${readback} Say “confirm ${details.kind}” to save, or “cancel” to discard.`,
        { step: 'confirm', started, details, review }, null);
    } catch (error) {
      if (operation !== controller) return;
      operation = null;
      if (details.kind === 'booking' && slotConflict(error)) {
        reply(`That slot is no longer available. ${dateQuestion}`, { step: 'date', kind: 'booking', started, doctor: details.doctor }, null);
      } else {
        reply(`I couldn’t prepare that demo ${details.kind} for review. Nothing was submitted. Enter the demo phone number again to retry.`, flow, null);
      }
    }
  }

  function unverifiedSave(kind: TaskDetails['kind']) {
    return `I couldn’t verify whether that ${kind} was saved. Check the demo dashboard, or say “confirm ${kind}” to retry the same request.`;
  }

  async function save(flow: Extract<Flow, { step: 'confirm' }>) {
    const { details, review, started } = flow;
    const attemptDuration = flow.attemptDuration ?? duration(started);
    const attemptedFlow = { ...flow, attemptDuration };
    const controller = new AbortController();
    operation = controller;
    update({ pending: details.kind, flow: attemptedFlow });
    try {
      const { id, bookingCode } = await api.confirm(review, attemptDuration, controller.signal);
      if (operation !== controller) return;
      operation = null;
      if (details.kind === 'booking') {
        update({ bookingCode });
        reply(`Demo booking saved: ${details.doctor.name}, ${displayDay(details.date)} at ${details.time} IST. Reference: ${id}. No real appointment was made.`, idle, null);
      } else {
        reply(`Demo callback request saved. Reference: ${id}. No one will call or transfer you from this demo.`, idle, null);
      }
    } catch (error) {
      if (operation !== controller) return;
      operation = null;
      if (details.kind === 'booking' && slotConflict(error)) {
        reply(`That slot is no longer available. ${dateQuestion}`, { step: 'date', kind: 'booking', started, doctor: details.doctor }, null);
      } else if (error instanceof VoiceApiError && (error.status === 401 || error.code === 'proposal_not_found')) {
        reply('This demo review is no longer available. Check the demo dashboard before starting another request.', idle, null);
      } else if (error instanceof VoiceApiError && (error.status === 400 || error.status === 422)) {
        reply(`The demo server didn’t accept that ${details.kind}. Check the demo dashboard before starting another request.`, idle, null);
      } else {
        reply(unverifiedSave(details.kind), attemptedFlow, null);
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

  function halt(started: number) {
    discardReview(snapshot.flow);
    abandonOperation();
    reply(SAFETY_REPLY, { step: 'safety' }, null);
    log({ intent: 'safety', durationSeconds: duration(started) });
  }

  async function assist(text: string, started: number) {
    const consentId = snapshot.overview?.aiPreview?.consentId;
    if (!conversationId || !consentId) return false;
    const controller = new AbortController();
    operation = controller;
    update({ pending: 'assistant' });
    const result = await api.assist(conversationId, text, consentId, controller.signal).catch((error: unknown) =>
      error instanceof VoiceApiError && (error.code === 'ai_consent_changed' || error.code === 'receptionist_disabled')
        ? { kind: 'consent_changed' } as const : null);
    if (operation !== controller) return true;
    operation = null;
    if (result?.kind === 'consent_changed') {
      conversationId = null;
      const overview = snapshot.overview;
      update({ aiEnabled: false, overview: overview && { ...overview, aiAvailable: false, aiPreview: null } });
      reply('AI settings changed. Guided mode is still available. Review the current disclosure to use AI again.', snapshot.flow, null);
      void load(true);
      return false;
    }
    update({ pending: null });
    if (!result || result.kind === 'fallback') return false;
    if (result.kind === 'safety') {
      if (result.urgency === 'urgent') halt(started);
      else reply(noClinicalAdvice);
      return true;
    }
    if (result.kind === 'answer') {
      reply(result.text);
      return true;
    }
    const prompts = {
      booking: 'book an appointment', availability: 'check availability', callback: 'request a callback', human: 'talk to staff',
    };
    if (result.workflow === 'reschedule' || result.workflow === 'cancellation') {
      reply(manageVisitReply);
      return true;
    }
    const prompt = prompts[result.workflow];
    await fromIdle(prompt, prompt, started);
    return true;
  }

  async function send(input: string) {
    const text = input.trim().slice(0, 500);
    if (!text || snapshot.flow.step === 'safety') return;
    const clean = normalize(text);
    const flow = snapshot.flow;
    const started = 'started' in flow ? flow.started : clock().getTime();
    if (/[a-f0-9]{32}/iu.test(input)) {
      if (isSeriousIntent(clean)) halt(started);
      else reply('Enter booking codes only in “Manage demo booking”, not in the conversation.');
      return;
    }
    update({ messages: [...snapshot.messages, message('visitor', text)] });
    if (isSeriousIntent(clean)) {
      halt(started);
      return;
    }

    if (/^(?:cancel|cancel demo|start over|never mind|nevermind|stop)(?: please)?$/.test(clean) ||
        (flow.step === 'confirm' && /^(?:no|do not confirm|don t confirm|dont confirm)$/.test(clean))) {
      if (cancelMutationGuard()) {
        reply('The confirmed request has already been submitted. Wait for the result or check the demo dashboard.');
      } else {
        const checking = snapshot.pending === 'assistant';
        const previouslySubmitted = flow.step === 'confirm' && flow.attemptDuration !== undefined;
        discardReview(flow);
        abandonOperation();
        reply(previouslySubmitted ? 'I’ve stopped retrying. Check the demo dashboard for the result of the submitted request.'
          : checking ? 'I’ve stopped waiting for the AI reply.' : flow.step === 'idle' ? 'There’s no demo request in progress.'
          : 'I’ve stopped this demo request. No booking or callback was submitted.', idle, null);
      }
      return;
    }
    if (isClinicalIntent(clean)) {
      reply(noClinicalAdvice);
      return;
    }
    if (snapshot.pending) {
      reply(snapshot.pending === 'availability' ? 'I’m still checking the demo schedule.'
        : snapshot.pending === 'review' ? 'I’m still preparing the details for review. Nothing has been submitted.'
        : snapshot.pending === 'assistant' ? 'I’m still checking your question.' : 'I’m waiting for the demo server to confirm the save.');
      return;
    }
    if (manageVisitIntent.test(clean) && !/\b(?:policy|fees?|charges|penalty)\b/.test(clean)) {
      reply(`${manageVisitReply}${flow.step === 'idle' ? '' : ' To discard the current unsaved request, say “cancel”.'}`);
      return;
    }

    switch (flow.step) {
      case 'idle':
        if (!snapshot.aiEnabled || !await assist(text, started)) await fromIdle(text, clean, started);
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
        await prepareReview(flow, phone);
        break;
      }
      case 'confirm': {
        const allowed = flow.details.kind === 'booking' ? /^(?:yes )?confirm(?: (?:booking|appointment))?$/ : /^(?:yes )?confirm(?: callback)?$/;
        if (allowed.test(clean)) await save(flow);
        else if (flow.attemptDuration !== undefined) reply(unverifiedSave(flow.details.kind));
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
    setAiEnabled(enabled: boolean) {
      if (enabled && !snapshot.overview?.aiAvailable) return;
      if (enabled === snapshot.aiEnabled) return;
      conversationId = enabled ? globalThis.crypto.randomUUID() : null;
      if (snapshot.pending === 'assistant') {
        abandonOperation();
        update({ aiEnabled: enabled, pending: null });
      } else {
        update({ aiEnabled: enabled });
      }
    },
    reset() {
      if (cancelMutationGuard()) return;
      const flow = snapshot.flow;
      if (flow.step === 'confirm' && flow.attemptDuration !== undefined) {
        reply(`${unverifiedSave(flow.details.kind)} Choose “Stop retrying” if you want to leave this request without retrying.`);
        return;
      }
      discardReview(snapshot.flow);
      abandonOperation();
      conversationId = null;
      update({ flow: idle, messages: [message('receptionist', greeting)], pending: null, aiEnabled: false, bookingCode: null });
    },
    stop() {
      const previous = directoryRequest;
      directoryRequest = null;
      previous?.abort();
      discardReview(snapshot.flow);
      abandonOperation();
    },
  };
}
