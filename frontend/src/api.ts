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
type CallbackDetails = Pick<Callback, 'callerName' | 'phone'> & { reason: 'staff' };
export type WorkspaceOverview = Omit<Overview, 'calls'> & { calls?: Call[] };
export type Staff = { username: string; role: 'staff' | 'admin'; workspaceKey: string };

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

function workspaceApi<Data extends WorkspaceOverview>(send: typeof request) {
  return {
    getOverview: (signal: AbortSignal) => send<Data>('/overview', { signal }),
    getAvailability(doctorId: string, date: string, signal: AbortSignal) {
      const query = new URLSearchParams({ doctorId, date });
      return send<Availability>(`/availability?${query}`, { signal });
    },
    createAppointment: (details: BookingDetails) => send<{ appointment: Appointment }>('/appointments', {
      method: 'POST', body: JSON.stringify(details),
    }),
    updateAppointment: ({ id, date, time, status }: Appointment, change: AppointmentChange) => send<{ appointment: Appointment }>(
      `/appointments/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ ...change, expected: { date, time, status } }) },
    ),
    createCallback: (details: CallbackDetails) => send<{ callback: Callback }>('/callbacks', {
      method: 'POST', body: JSON.stringify(details),
    }),
    completeCallback: (id: string) => send<{ callback: Callback }>(
      `/callbacks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'completed' }) },
    ),
  };
}

export type WorkspaceApi = ReturnType<typeof workspaceApi<WorkspaceOverview>>;
export const demoApi = workspaceApi<Overview>(request);

function staffRequest<Result>(path: string, options?: RequestInit) {
  return request<Result>(`/staff${path}`, { ...options, cache: 'no-store', redirect: 'error' });
}

type StaffResponse = { staff: Staff };
export const getStaffSession = (signal: AbortSignal) => staffRequest<StaffResponse>('/session', { signal });
export const signInStaff = (username: string, password: string, signal: AbortSignal) => staffRequest<StaffResponse>('/login', {
  method: 'POST', body: JSON.stringify({ username, password }), signal,
});
export const signOutStaff = (signal: AbortSignal) => staffRequest<{ signedOut: true }>('/logout', {
  method: 'POST', body: '{}', signal,
});

export function createStaffWorkspace(staff: Staff, onSessionEnd: (disabled: boolean) => void) {
  const lifetime = new AbortController();

  function endSession(disabled = false) {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    onSessionEnd(disabled);
  }

  async function send<Result>(path: string, options?: RequestInit) {
    lifetime.signal.throwIfAborted();
    const signal = options?.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal;
    try {
      return await staffRequest<Result>(path, { ...options, signal });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) endSession();
      throw error;
    }
  }

  async function checkSession(signal: AbortSignal) {
    try {
      const { staff: current } = await send<StaffResponse>('/session', { signal });
      if (current.username !== staff.username || current.workspaceKey !== staff.workspaceKey || current.role !== staff.role) endSession();
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) endSession(true);
      throw error;
    }
  }

  return {
    staff,
    api: workspaceApi<Omit<Overview, 'calls'>>(send),
    getCalls: (signal: AbortSignal) => send<{ calls: Call[] }>('/calls', { signal }),
    checkSession,
    close: () => lifetime.abort(),
  };
}

export type StaffWorkspace = ReturnType<typeof createStaffWorkspace>;

export function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}
