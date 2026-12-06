export type Doctor = { id: string; name: string; specialty: string };
type Faq = { id: string; question: string; answer: string };
type AiPreview = { consentId: string } & (
  { provider: 'openai' | 'ollama'; egress: 'canonical_examples' }
  | { provider: 'ollama'; egress: 'loopback_fictional_prompts' }
);

export type Overview = {
  aiAvailable: boolean;
  aiPreview: AiPreview | null;
  localSpeechConsentId?: string;
  localSpeechPlayback: boolean;
  clinic: {
    name: string;
    address: string;
    phone: string;
    email: string;
    hours: unknown;
    appointmentPolicy: string;
    faqs: Faq[];
  };
  doctors: Doctor[];
};

export type CallbackReason = 'appointment' | 'staff' | 'other';
export type ReviewRequest =
  | { action: 'book_appointment'; details: { doctorId: string; date: string; time: string; patientName: string; phone: string } }
  | { action: 'create_callback'; details: { callerName: string; phone: string; reason: CallbackReason } };
export type ReviewReference = { conversationId: string; proposalId: string };
type Call = { intent: 'faq' | 'availability' | 'safety'; durationSeconds: number; faqId?: string };
export const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const workflows = ['booking', 'availability', 'reschedule', 'cancellation', 'callback', 'human'] as const;
type Workflow = typeof workflows[number];
type ReceptionistTurn = { kind: 'fallback' } | { kind: 'answer'; text: string }
  | { kind: 'workflow'; workflow: Workflow } | { kind: 'safety'; urgency: 'urgent' | 'administrative_only' };

export class VoiceApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code || 'Voice demo request failed');
    this.status = status;
    this.code = code;
  }
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function invalidResponse(): never {
  throw new VoiceApiError(0, 'INVALID_RESPONSE');
}

function readAiPreview(raw: unknown): AiPreview | null {
  if (!record(raw)) return null;
  const { provider, egress, consentId } = raw;
  if (typeof consentId !== 'string' || !uuidV4.test(consentId)) return null;
  if (egress === 'canonical_examples' && (provider === 'openai' || provider === 'ollama')) return { provider, egress, consentId };
  if (egress === 'loopback_fictional_prompts' && provider === 'ollama') return { provider, egress, consentId };
  return null;
}

function readOverview(raw: unknown): Overview {
  if (!record(raw) || !record(raw.clinic) || !text(raw.clinic.name) ||
      !Array.isArray(raw.clinic.faqs) || !Array.isArray(raw.doctors)) invalidResponse();

  const clinic = raw.clinic;
  const faqs = raw.clinic.faqs.flatMap((item: unknown) => {
    if (!record(item)) return [];
    const { id, question, answer } = item;
    return text(id) && text(question) && text(answer)
      ? [{ id: text(id), question: text(question), answer: text(answer) }]
      : [];
  });
  const doctors = raw.doctors.flatMap((item: unknown) => {
    if (!record(item) || !text(item.id) || !text(item.name)) return [];
    return [{ id: text(item.id), name: text(item.name), specialty: text(item.specialty) }];
  });
  const aiPreview = raw.aiAvailable === true ? readAiPreview(raw.aiPreview) : null;
  const speechPreview = record(raw.localSpeechPreview) ? raw.localSpeechPreview : null;
  const speechConsent = speechPreview?.consentId;
  return {
    aiAvailable: aiPreview !== null,
    aiPreview,
    localSpeechConsentId: typeof speechConsent === 'string' && uuidV4.test(speechConsent) ? speechConsent : undefined,
    localSpeechPlayback: speechPreview?.playback === true,
    clinic: {
      name: text(clinic.name), address: text(clinic.address), phone: text(clinic.phone), email: text(clinic.email),
      hours: clinic.hours, appointmentPolicy: text(clinic.appointmentPolicy), faqs,
    },
    doctors,
  };
}

function receipt(raw: unknown): { id: string; bookingCode: string | null } {
  if (!record(raw) || raw.error || !record(raw.receipt)) invalidResponse();
  const receiptId = raw.receipt.id;
  const id = typeof receiptId === 'number' && Number.isSafeInteger(receiptId) && receiptId > 0 ? String(receiptId) : text(receiptId);
  const bookingCode = raw.bookingCode;
  if (!id || (bookingCode !== undefined && (typeof bookingCode !== 'string' || !/^[a-f0-9]{32}$/u.test(bookingCode)))) invalidResponse();
  return { id, bookingCode: bookingCode ?? null };
}

export function createVoiceRequest(fetcher: typeof fetch = (url, options) => globalThis.fetch(url, options)) {
  return async (path: string, payload?: object, signal?: AbortSignal, deadlineMs = 12_000): Promise<unknown> => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, deadlineMs);
    try {
      const response = await fetcher(path, {
        method: payload ? 'POST' : 'GET',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        signal: controller.signal,
        headers: payload ? { 'Content-Type': 'application/json' } : undefined,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      const data: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new VoiceApiError(response.status, record(data) ? text(data.code) : '');
      return data;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  };
}

export function createVoiceApi(fetcher?: typeof fetch) {
  const request = createVoiceRequest(fetcher);
  return {
    async overview(signal?: AbortSignal) {
      return readOverview(await request('/api/clinic', undefined, signal));
    },
    async assist(conversationId: string, message: string, consentId: string, signal: AbortSignal): Promise<ReceptionistTurn> {
      const data = await request('/api/receptionist/turn', { conversationId, message, consentId, synthetic: true }, signal);
      if (!record(data)) return invalidResponse();
      if (data.kind === 'fallback') return { kind: 'fallback' };
      if (data.kind === 'answer' && typeof data.text === 'string' && data.text.trim() && data.text.length <= 4096) {
        return { kind: 'answer', text: data.text };
      }
      const workflow = workflows.find((value) => value === data.workflow);
      if (data.kind === 'workflow' && workflow) return { kind: 'workflow', workflow };
      if (data.kind === 'safety' && (data.urgency === 'urgent' || data.urgency === 'administrative_only')) {
        return { kind: 'safety', urgency: data.urgency };
      }
      return invalidResponse();
    },
    async availability(doctorId: string, date: string, signal: AbortSignal): Promise<string[]> {
      const query = new URLSearchParams({ doctorId, date });
      const data = await request(`/api/availability?${query}`, undefined, signal);
      if (!record(data) || data.doctorId !== doctorId || data.date !== date || !Array.isArray(data.slots) ||
          !data.slots.every((slot: unknown) => typeof slot === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(slot))) {
        invalidResponse();
      }
      return [...new Set<string>(data.slots)].sort();
    },
    async propose(conversationId: string, draft: ReviewRequest, signal: AbortSignal): Promise<ReviewReference> {
      const data = await request('/api/receptionist/actions/propose', { conversationId, synthetic: true, ...draft }, signal);
      if (!record(data) || !record(data.proposal)) return invalidResponse();
      const { id, action, readback, expiresAt } = data.proposal;
      const fields = Object.entries(draft.details);
      if (typeof id !== 'string' || !uuidV4.test(id) || action !== draft.action ||
          typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt)) || !record(readback) ||
          Object.keys(readback).length !== fields.length || !fields.every(([key, value]) => readback[key] === value)) {
        return invalidResponse();
      }
      return { conversationId, proposalId: id };
    },
    async confirm(review: ReviewReference, durationSeconds: number, signal: AbortSignal) {
      return receipt(await request('/api/receptionist/actions/confirm', { ...review, synthetic: true, confirmed: true, durationSeconds }, signal));
    },
    async discard(review: ReviewReference) {
      await request('/api/receptionist/actions/discard', { ...review, synthetic: true });
    },
    async log(payload: Call) {
      await request('/api/calls', payload);
    },
  };
}

export type VoiceApi = ReturnType<typeof createVoiceApi>;
