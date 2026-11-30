export type ClinicDetail = string | number | boolean | null | ClinicDetail[] | { [key: string]: ClinicDetail };

export type Clinic = {
  name: string;
  address: string;
  phone: string;
  email: string;
  hours: ClinicDetail;
  timezone: string;
  appointmentPolicy: ClinicDetail;
  faqs: { id: string; question: string; answer: string }[];
};

export type Doctor = {
  id: string;
  name: string;
  specialty: string;
  durationMinutes: number;
  hours: ClinicDetail;
};

export type Appointment = {
  id: string;
  doctorId: string;
  patientName: string;
  phone: string;
  date: string;
  time: string;
  status: 'booked' | 'cancelled';
};

export type Call = {
  id: string;
  callerName: string | null;
  phone: string | null;
  intent: string;
  status: string;
  durationSeconds: number | null;
  summary: string;
  outcome: string;
  callbackId: string | null;
  createdAt: string;
};

export type Callback = {
  id: string;
  callerName: string;
  phone: string;
  reason: string;
  status: 'pending' | 'completed';
  createdAt: string;
};

export type Overview = {
  clinic: Clinic;
  doctors: Doctor[];
  appointments: Appointment[];
  calls: Call[];
  callbacks: Callback[];
};

type BookingDetails = Pick<Appointment, 'doctorId' | 'date' | 'time' | 'patientName' | 'phone'>;
type AppointmentChange = { status: 'cancelled' } | Pick<Appointment, 'date' | 'time'>;
type Availability = { doctorId: string; date: string; slots: string[] };

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<Result>(path: string, options: RequestInit = {}): Promise<Result> {
  const response = await fetch(`/api${path}`, {
    ...options,
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  const payload = await response.json().catch(() => null);

  if (options.signal?.aborted) throw options.signal.reason;
  if (!response.ok || !payload) {
    const message = typeof payload?.error === 'string' ? payload.error : 'The server did not return the expected response.';
    throw new ApiError(message, response.status, payload?.code);
  }

  return payload as Result;
}

let session: Promise<void> | undefined;

export function startSession() {
  session ??= request<{ demo: boolean }>('/session', { method: 'POST', body: '{}' })
    .then((result) => {
      if (result.demo !== true) throw new Error('The server did not start a demo session.');
    })
    .catch((error: unknown) => {
      session = undefined;
      throw error;
    });
  return session;
}

export const getOverview = (signal: AbortSignal) => request<Overview>('/overview', { signal });

export function getAvailability(doctorId: string, date: string, signal: AbortSignal) {
  const query = new URLSearchParams({ doctorId, date });
  return request<Availability>(`/availability?${query}`, { signal });
}

export const createAppointment = (details: BookingDetails) => request<{ appointment: Appointment }>('/appointments', {
  method: 'POST', body: JSON.stringify(details),
});

export const updateAppointment = (id: string, change: AppointmentChange) => request<{ appointment: Appointment }>(
  `/appointments/${encodeURIComponent(id)}`,
  { method: 'PATCH', body: JSON.stringify(change) },
);

export const completeCallback = (id: string) => request<{ callback: Callback }>(
  `/callbacks/${encodeURIComponent(id)}`,
  { method: 'PATCH', body: JSON.stringify({ status: 'completed' }) },
);

export function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}
