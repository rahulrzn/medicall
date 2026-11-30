import { randomBytes, randomUUID } from 'node:crypto';
import { DataError } from '../data.mjs';
import { bookingReceiptKey } from '../booking-code.mjs';

const lifetimeMs = 2 * 60_000;
const maxEntries = 300;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const aliasWord = /^(?:\p{L}\p{M}*\.|\p{L}[\p{L}\p{M}]*(?:['\u2019-]\p{L}[\p{L}\p{M}]*)*)$/u;
const bookingAction = 'book_appointment';
const schemas = new Map([
  [bookingAction, ['doctorId', 'date', 'time', 'patientName', 'phone']],
  ['create_callback', ['callerName', 'phone', 'reason']],
]);
const callbackReasons = ['appointment', 'staff', 'other'];

function invalidDetails() {
  return new DataError(400, 'invalid_action_details', 'Send only the required action fields as strings.');
}

function normalizeDetails(action, keys, details) {
  if (details === null || typeof details !== 'object' ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(details)) || Reflect.ownKeys(details).length !== keys.length) {
    throw invalidDetails();
  }
  const readback = Object.fromEntries(keys.map((key) => {
    const field = Object.getOwnPropertyDescriptor(details, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || typeof field.value !== 'string') throw invalidDetails();
    return [key, field.value];
  }));

  const nameField = action === bookingAction ? 'patientName' : 'callerName';
  const rawName = readback[nameField];
  const name = rawName.length <= 240 ? rawName.normalize('NFC').replace(/^ +| +$/g, '') : '';
  if ([...name].length > 60 || !name.split(' ').every((word) => aliasWord.test(word))) {
    throw new DataError(400, 'invalid_alias', 'Use a fictional alias of up to 60 characters with letters and simple name punctuation.');
  }
  readback[nameField] = name;
  if (!/^00000000[0-9]{2}$/u.test(readback.phone)) {
    throw new DataError(400, 'invalid_phone', 'Use a demo number from 0000000000 through 0000000099.');
  }
  if (action === bookingAction) {
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(readback.time)) {
      throw new DataError(400, 'invalid_time', 'Use a valid time in 24-hour HH:MM format.');
    }
  } else if (!callbackReasons.includes(readback.reason)) {
    throw new DataError(400, 'invalid_reason', 'Choose appointment, staff or other.');
  }
  return readback;
}

function proposalView(id, { action, readback, expiresAt }) {
  return { id, action, readback: { ...readback }, expiresAt: new Date(expiresAt).toISOString() };
}

function owns(entry, session, conversationId) {
  return entry?.session === session && entry?.conversationId === conversationId;
}

export function createConfirmedActions({ store, now = () => new Date() }) {
  const entries = new Map();

  function openScope(session, conversationId) {
    const instant = now().getTime();
    if (!Number.isFinite(instant)) throw new DataError(500, 'invalid_clock', 'The demo clock is invalid.');
    for (const [id, entry] of entries) {
      if (entry.expiresAt <= instant) entries.delete(id);
    }
    if (!store.hasSession(session)) throw new DataError(401, 'session_required', 'An active demo session is required.');
    if (typeof conversationId !== 'string' || !uuid.test(conversationId)) {
      throw new DataError(400, 'invalid_conversation', 'Send a valid conversation ID.');
    }
    return instant;
  }

  function findOwned(session, conversationId, id) {
    openScope(session, conversationId);
    const entry = entries.get(id);
    return owns(entry, session, conversationId) ? entry : undefined;
  }

  function checkAvailable(session, { doctorId, date, time }, pendingId) {
    if (!store.availability(session, { doctorId, date }).slots.includes(time)) {
      if (pendingId) entries.delete(pendingId);
      throw new DataError(409, 'slot_unavailable', 'This slot is no longer available for review.');
    }
  }

  const actions = {
    propose(session, conversationId, action, details) {
      const instant = openScope(session, conversationId);
      const keys = schemas.get(action);
      if (!keys) throw new DataError(400, 'invalid_action', 'Only demo booking and callback creation can be reviewed.');
      const readback = normalizeDetails(action, keys, details);

      let pendingId;
      for (const [id, entry] of entries) {
        if (!owns(entry, session, conversationId)) continue;
        if (entry.action === action && keys.every((key) => entry.readback[key] === readback[key])) {
          if (action === bookingAction && !entry.requestId) checkAvailable(session, readback, id);
          return proposalView(id, entry);
        }
        if (!entry.receipt) pendingId = id;
      }
      if (!pendingId && entries.size >= maxEntries) {
        throw new DataError(429, 'proposal_limit', 'The demo review limit has been reached. Try again shortly.');
      }
      if (action === bookingAction) checkAvailable(session, readback);

      const id = randomUUID();
      const entry = { session, conversationId, action, readback, expiresAt: instant + lifetimeMs };
      if (pendingId) entries.delete(pendingId);
      entries.set(id, entry);
      return proposalView(id, entry);
    },

    confirm(session, conversationId, id, durationSeconds = 0) {
      const entry = findOwned(session, conversationId, id);
      if (!entry) throw new DataError(404, 'proposal_not_found', 'No active demo review was found.');
      if (!Number.isInteger(durationSeconds) || durationSeconds < 0 || durationSeconds > 3600) {
        throw new DataError(400, 'invalid_duration', 'Send a duration from 0 to 3600 whole seconds.');
      }
      if (!entry.receipt) {
        if (entry.action === bookingAction) entry.bookingCode ??= randomBytes(16).toString('hex');
        entry.requestId ??= entry.bookingCode ? bookingReceiptKey(entry.bookingCode) : randomUUID();
        entry.durationSeconds ??= durationSeconds;
        const body = { ...entry.readback, source: 'voice', requestId: entry.requestId, durationSeconds: entry.durationSeconds };
        try {
          entry.receipt = entry.action === bookingAction ? store.bookManaged(session, body) : store.createCallback(session, body);
        } catch (error) {
          if (error instanceof DataError && error.status < 500) entries.delete(id);
          throw error;
        }
      }
      return { ...entry.receipt };
    },

    confirmWithCode(session, conversationId, id, durationSeconds) {
      const receipt = actions.confirm(session, conversationId, id, durationSeconds);
      const bookingCode = entries.get(id)?.bookingCode;
      return bookingCode ? { receipt, bookingCode } : { receipt };
    },

    discard(session, conversationId, id) {
      const entry = findOwned(session, conversationId, id);
      return Boolean(entry && !entry.receipt && entries.delete(id));
    },

    reset(session, conversationId) {
      openScope(session, conversationId);
      let removed = false;
      for (const [id, entry] of entries) {
        if (owns(entry, session, conversationId)) removed = entries.delete(id);
      }
      return removed;
    },
  };
  return actions;
}
