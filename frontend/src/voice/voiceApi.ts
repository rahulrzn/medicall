export type Doctor = { id: string; name: string; specialty: string };
type Faq = { id: string; question: string; answer: string };

export type Overview = {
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

type Outcome = { phone: string; source: 'voice'; durationSeconds: number };
type Appointment = Outcome & { doctorId: string; date: string; time: string; patientName: string };
export type CallbackReason = 'appointment' | 'staff' | 'other';
type Callback = Outcome & { callerName: string; reason: CallbackReason };
type Call = { intent: 'faq' | 'availability' | 'safety'; durationSeconds: number; faqId?: string };

export class VoiceApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code || 'Voice demo request failed');
    this.status = status;
    this.code = code;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function invalidResponse(): never {
  throw new VoiceApiError(0, 'INVALID_RESPONSE');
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
  return {
    clinic: {
      name: text(clinic.name), address: text(clinic.address), phone: text(clinic.phone), email: text(clinic.email),
      hours: clinic.hours, appointmentPolicy: text(clinic.appointmentPolicy), faqs,
    },
    doctors,
  };
}

function receipt(raw: unknown, key: 'appointment' | 'callback'): string {
  if (!record(raw) || raw.error || !record(raw[key])) invalidResponse();
  const id = raw[key].id;
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id);
  return text(id) || invalidResponse();
}

export function createVoiceApi(fetcher: typeof fetch = (url, options) => globalThis.fetch(url, options)) {
  async function request(path: string, payload?: object, signal?: AbortSignal): Promise<unknown> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 12_000);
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
  }

  return {
    async overview(signal?: AbortSignal) {
      return readOverview(await request('/api/overview', undefined, signal));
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
    async appointment(payload: Appointment, signal: AbortSignal) {
      return receipt(await request('/api/appointments', payload, signal), 'appointment');
    },
    async callback(payload: Callback, signal: AbortSignal) {
      return receipt(await request('/api/callbacks', payload, signal), 'callback');
    },
    async log(payload: Call) {
      await request('/api/calls', payload);
    },
  };
}

export type VoiceApi = ReturnType<typeof createVoiceApi>;
