import { createVoiceRequest, invalidResponse, record, uuidV4 } from './voiceApi';
import type { ReviewReference, VoiceApi } from './voiceApi';

type ManagedVisit = { doctorId: string; date: string; time: string; status: 'booked' | 'cancelled' };
type Change = { kind: 'cancel' } | { kind: 'move'; date: string; time: string };
type ManagementReview = ReviewReference & { before: ManagedVisit; after: ManagedVisit };

function readVisit(raw: unknown): ManagedVisit {
  if (!record(raw) || Object.keys(raw).length !== 4) return invalidResponse();
  const { doctorId, date, time, status } = raw;
  if (typeof doctorId !== 'string' || !doctorId || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date) ||
      typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time) || (status !== 'booked' && status !== 'cancelled')) {
    return invalidResponse();
  }
  return { doctorId, date, time, status };
}

function sameVisit(first: ManagedVisit, second: ManagedVisit) {
  return first.doctorId === second.doctorId && first.date === second.date && first.time === second.time && first.status === second.status;
}

export function createBookingManagementApi(availability: VoiceApi['availability'], fetcher?: typeof fetch) {
  const request = createVoiceRequest(fetcher);
  let conversationId: string | undefined;
  function post(operation: string, fields: object, signal?: AbortSignal) {
    return request(`/api/receptionist/bookings/${operation}`, { synthetic: true, ...fields }, signal);
  }

  return {
    availability,
    async lookup(code: string, signal: AbortSignal) {
      const data = await post('lookup', { code }, signal);
      return readVisit(record(data) ? data.appointment : null);
    },
    async propose(code: string, change: Change, signal: AbortSignal): Promise<ManagementReview> {
      const scope = conversationId ??= globalThis.crypto.randomUUID();
      const data = await post('propose', { conversationId: scope, code, change }, signal);
      if (!record(data) || !record(data.review)) return invalidResponse();
      const { proposalId, before: previous, after: next } = data.review;
      if (data.review.conversationId !== scope || typeof proposalId !== 'string' || !uuidV4.test(proposalId)) return invalidResponse();
      const before = readVisit(previous);
      const after = readVisit(next);
      const expected: ManagedVisit = change.kind === 'cancel' ? { ...before, status: 'cancelled' }
        : { ...before, date: change.date, time: change.time };
      if (before.status !== 'booked' || sameVisit(before, after) || !sameVisit(expected, after)) return invalidResponse();
      return { conversationId: scope, proposalId, before, after };
    },
    async confirm({ conversationId, proposalId, after }: ManagementReview, signal: AbortSignal) {
      const data = await post('confirm', { conversationId, proposalId, confirmed: true }, signal);
      const visit = readVisit(record(data) ? data.appointment : null);
      if (!sameVisit(visit, after)) return invalidResponse();
      return visit;
    },
    async discard({ conversationId, proposalId }: ManagementReview) {
      await post('discard', { conversationId, proposalId });
    },
  };
}

export type BookingManagementApi = ReturnType<typeof createBookingManagementApi>;
