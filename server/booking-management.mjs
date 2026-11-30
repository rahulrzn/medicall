import { randomUUID } from 'node:crypto';
import { DataError } from './data.mjs';
import { bookingCodePattern, bookingReceiptKey, changeReceiptPrefix } from './booking-code.mjs';

const reviewLifetime = 2 * 60_000;
const maxReviews = 300;
const maxWorkspaceReviews = 8;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function bookingKey(code) {
  if (typeof code !== 'string' || !bookingCodePattern.test(code)) {
    throw new DataError(400, 'invalid_booking_code', 'Enter the 32-character demo booking code.');
  }
  return bookingReceiptKey(code);
}

function normalizeChange(change) {
  if (change && typeof change === 'object' && !Array.isArray(change)) {
    const keys = Object.keys(change);
    if (keys.length === 1 && change.kind === 'cancel') return { kind: 'cancel' };
    if (keys.length === 3 && change.kind === 'move' && typeof change.date === 'string' && typeof change.time === 'string') {
      return { kind: 'move', date: change.date, time: change.time };
    }
  }
  throw new DataError(400, 'invalid_booking_change', 'Choose a cancellation or provide only the new date and time.');
}

export function createBookingManagement(store, now = Date.now) {
  const reviews = new Map();

  function sweep(conversationId, proposalId = conversationId) {
    if (![conversationId, proposalId].every((value) => typeof value === 'string' && uuid.test(value))) {
      throw new DataError(400, 'invalid_booking_review', 'Send valid review identifiers.');
    }
    const time = now();
    for (const [key, review] of reviews) {
      if (review.expiresAt <= time) reviews.delete(key);
    }
    return time;
  }

  function reviewKey(session, conversationId) {
    return `${session}:${conversationId}`;
  }

  return {
    lookup(session, code) {
      return store.lookupManagedBooking(session, bookingKey(code));
    },
    propose(session, conversationId, code, rawChange) {
      const time = sweep(conversationId);
      const key = reviewKey(session, conversationId);
      const booking = bookingKey(code);
      const change = normalizeChange(rawChange);
      const { before, after } = store.previewManagedBooking(session, booking, change);
      if (!reviews.has(key)) {
        const prefix = `${session}:`;
        const workspaceReviews = [...reviews.keys()].filter((entry) => entry.startsWith(prefix)).length;
        if (reviews.size >= maxReviews || workspaceReviews >= maxWorkspaceReviews) {
          throw new DataError(429, 'proposal_limit', 'The demo review limit has been reached. Try again shortly.');
        }
      }
      const proposalId = randomUUID();
      reviews.set(key, { proposalId, bookingKey: booking, change, before, expiresAt: time + reviewLifetime });
      return { conversationId, proposalId, before, after };
    },
    confirm(session, conversationId, proposalId) {
      sweep(conversationId, proposalId);
      const key = reviewKey(session, conversationId);
      const requestId = `${changeReceiptPrefix}${conversationId}_${proposalId}`;
      const review = reviews.get(key);
      if (review?.proposalId !== proposalId) {
        const receipt = store.replayManagedBooking(session, requestId);
        if (receipt) return receipt;
        throw new DataError(404, 'proposal_not_found', 'No active demo review was found.');
      }
      try {
        const receipt = store.confirmManagedBooking(session, requestId, review);
        reviews.delete(key);
        return receipt;
      } catch (error) {
        if (error instanceof DataError && error.status < 500) reviews.delete(key);
        throw error;
      }
    },
    discard(session, conversationId, proposalId) {
      sweep(conversationId, proposalId);
      const key = reviewKey(session, conversationId);
      return reviews.get(key)?.proposalId === proposalId && reviews.delete(key);
    },
  };
}
