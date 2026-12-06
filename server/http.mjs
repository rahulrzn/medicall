import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataError } from './data.mjs';
import { createConfirmedActions } from './ai/confirmed-actions.mjs';
import { reservedBookingRequestId } from './booking-code.mjs';
import { createBookingManagement } from './booking-management.mjs';
import { createStaffAudit } from './auth/audit.mjs';
import { conversationLanguages, createLocalVoiceConversation } from './voice/conversation.mjs';
import { speechLanguages } from './voice/local.mjs';

const BODY_LIMIT = 4096;
const LOCAL_AUDIO_LIMIT = 44 + 12 * 16_000 * 2;
const LOCAL_SPEECH_PATH = '/api/speech/local';
const LOCAL_PLAYBACK_PATH = `${LOCAL_SPEECH_PATH}/playback`;
const LOCAL_PLAYBACK_AUDIO_LIMIT = 44 + 30 * 48_000 * 2;
const LOCAL_PLAYBACK_RATE = { windowMs: 60_000, attempts: 8 };
const PLAYBACK_JSON = /^[\t\n\r ]*\{[\t\n\r ]*"(?:[^"\\]|\\.)*"[\t\n\r ]*:[\t\n\r ]*"(?:[^"\\]|\\.)*"[\t\n\r ]*\}[\t\n\r ]*$/u;
const UNSUPPORTED_SPEECH_CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u;
const SESSION_AGE = 7 * 24 * 60 * 60;
const DEMO_SESSION_RATE = { windowMs: 60_000, perAddress: 40, process: 240 };
const HEALTH_PROBE_SESSION = '0'.repeat(64);
export const DEFAULT_DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const REVIEW_ROUTE = /^\/api\/receptionist\/actions\/(propose|confirm|discard|reset)$/u;
const REVIEW_FIELDS = { propose: ['action', 'details'], confirm: ['proposalId', 'confirmed'], discard: ['proposalId'], reset: [] };
const BOOKING_ROUTE = /^\/api\/receptionist\/bookings\/(lookup|propose|confirm|discard)$/u;
const BOOKING_FIELDS = {
  lookup: ['code'], propose: ['conversationId', 'code', 'change'],
  confirm: ['conversationId', 'proposalId', 'confirmed'], discard: ['conversationId', 'proposalId'],
};
const STAFF_MUTATION = /^\/(appointments|callbacks)\/([a-z\d-]{1,80})$/u;
const STAFF_AUDIT_ACTIONS = new Map([
  ['POST /login', 'auth.sign_in'], ['POST /logout', 'auth.sign_out'],
  ['GET /overview', 'workspace.read'], ['GET /calls', 'calls.read'],
  ['POST /appointments', 'appointment.create'], ['POST /callbacks', 'callback.create'],
]);
const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml'], ['.png', 'image/png'],
  ['.webp', 'image/webp'], ['.ico', 'image/x-icon'], ['.woff2', 'font/woff2'],
]);

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'content_type', 'Send a JSON object.');
  }
  const tooLarge = new HttpError(413, 'body_too_large', 'This request exceeds the demo size limit.');
  if (Number(request.headers['content-length']) > BODY_LIMIT) throw tooLarge;
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw tooLarge;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function readObject(request) {
  const body = await readJsonBody(request);
  try {
    const value = JSON.parse(body.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Send a valid JSON object.');
  }
}

async function readPlaybackText(request) {
  if (request.headers['content-encoding'] !== undefined) {
    throw new HttpError(415, 'content_type', 'Send an uncompressed JSON object.');
  }
  const body = await readJsonBody(request);
  let text;
  try {
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
    if (!PLAYBACK_JSON.test(source)) throw new Error();
    const value = JSON.parse(source);
    if (!Object.hasOwn(value, 'text')) throw new Error();
    text = value.text;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Send a JSON object with only a text field.');
  }
  if (!text.isWellFormed() || [...text].length > 500 || /^[\p{White_Space}\uFEFF]*$/u.test(text)
    || UNSUPPORTED_SPEECH_CONTROLS.test(text)) {
    throw new HttpError(400, 'invalid_speech_text', 'Send nonblank text of up to 500 characters for local playback.');
  }
  return text;
}

async function readLocalAudio(request) {
  if (request.headers['content-type']?.toLowerCase() !== 'audio/wav' || request.headers['content-encoding'] !== undefined) {
    throw new HttpError(415, 'content_type', 'Send an uncompressed WAV recording.');
  }
  const length = request.headers['content-length'];
  if (!length || !/^\d+$/u.test(length)) throw new HttpError(411, 'length_required', 'Send a complete recording.');
  const size = Number(length);
  const tooLarge = new HttpError(413, 'body_too_large', 'Record for no more than 12 seconds.');
  if (size > LOCAL_AUDIO_LIMIT) throw tooLarge;
  if (size < 44) throw new HttpError(400, 'invalid_audio', 'Record a short message and try again.');
  const audio = Buffer.alloc(size);
  let offset = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (offset + chunk.length > size) throw tooLarge;
    offset += chunk.copy(audio, offset);
  }
  if (offset !== size) throw new HttpError(400, 'invalid_audio', 'The recording was incomplete.');
  return audio;
}

async function readStaffCreation(request) {
  const body = await readObject(request);
  if (body.source === 'voice') {
    throw new HttpError(400, 'confirmation_required', 'Receptionist requests must use a confirmed review.');
  }
  if (reservedBookingRequestId(body.requestId)) {
    throw new HttpError(400, 'invalid_request_id', 'This request ID is reserved by the demo receptionist.');
  }
  return body;
}

function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function cookieSession(request) {
  const cookie = /(?:^|;\s*)medicall_demo=([a-f0-9]{64})(?:;|$)/u.exec(request.headers.cookie ?? '');
  return cookie ? digest(cookie[1]) : null;
}

const staffCookieName = '__Secure-medicall_staff';
const staffCookieAttributes = 'Path=/api/staff; HttpOnly; Secure; SameSite=Strict';

function staffCookieToken(request) {
  const cookies = (request.headers.cookie ?? '').split(';').map((entry) => entry.trim());
  const matches = cookies.filter((entry) => entry.startsWith(`${staffCookieName}=`));
  return matches.length === 1 ? matches[0].slice(staffCookieName.length + 1) : null;
}

function checkOrigin(request, publicOrigin, required = false) {
  const origin = request.headers.origin;
  const fetchSite = request.headers['sec-fetch-site'];
  if (fetchSite === 'cross-site' || fetchSite === 'same-site' || ((required || origin) && origin !== (publicOrigin || `http://${request.headers.host}`))) {
    throw new HttpError(403, 'origin_denied', 'Open the demo on its own origin.');
  }
}

function localSpeechOrigin(request) {
  const address = request.socket.localAddress;
  const host = address === '::1' ? '[::1]' : address === '127.0.0.1' ? address : null;
  const port = request.socket.localPort;
  const authority = host && (port === 80 ? host : `${host}:${port}`);
  return authority && request.headers.host === authority ? `http://${authority}` : null;
}

async function servePage(request, response, pathname, dist) {
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'method_not_allowed', 'Use GET or HEAD.');
  const file = resolve(dist, `.${pathname === '/' ? '/index.html' : decodeURIComponent(pathname)}`);
  const extension = extname(file);
  if (!file.startsWith(`${dist}${sep}`) || !MIME.has(extension)) throw new HttpError(404, 'not_found', 'Page not found.');
  let content;
  try {
    const [publicRoot, publicFile] = await Promise.all([realpath(dist), realpath(file)]);
    if (!publicFile.startsWith(`${publicRoot}${sep}`)) throw new HttpError(404, 'not_found', 'Page not found.');
    content = await readFile(publicFile);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EISDIR') throw error;
    if (pathname === '/') throw new HttpError(503, 'build_missing', 'Build the web app with npm run build first.');
    throw new HttpError(404, 'not_found', 'Page not found.');
  }
  response.writeHead(200, {
    'Content-Type': MIME.get(extension),
    'Content-Length': content.length,
    'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  response.end(request.method === 'HEAD' ? undefined : content);
}

export function createApp({ store, dist = DEFAULT_DIST, publicOrigin, receptionist, aiPreview, staffAccess, writeStaffAudit, staffAuditReady, localSpeech, localVoiceProvider, trustedProxy }) {
  if (staffAccess && (!publicOrigin?.startsWith('https://') || URL.parse(publicOrigin)?.origin !== publicOrigin)) {
    throw new TypeError('Staff preview requires an exact HTTPS public origin.');
  }
  const distRoot = resolve(dist);
  const secure = publicOrigin ? '; Secure' : '';
  const { provider, egress } = aiPreview ?? {};
  const preview = receptionist && (
    (egress === 'canonical_examples' && (provider === 'openai' || provider === 'ollama')) ||
    (egress === 'loopback_fictional_prompts' && provider === 'ollama')
  ) ? { provider, egress, consentId: randomUUID() } : undefined;
  const confirmedActions = createConfirmedActions({ store });
  const localVoice = !publicOrigin && localVoiceProvider && createLocalVoiceConversation({ store, actions: confirmedActions, provider: localVoiceProvider });
  const bookingManagement = createBookingManagement(store);
  const staffAudit = staffAccess && writeStaffAudit && createStaffAudit(writeStaffAudit);
  const sessionRate = new Map();
  let sessionWindowEnd = 0;
  let sessionTotal = 0;
  const speechConsent = !publicOrigin && localSpeech ? randomUUID() : null;
  const playbackEnabled = speechConsent && typeof localSpeech.synthesize === 'function';
  let speechActive = false;
  let speechWindow = -1;
  let speechAttempts = 0;
  let playbackActive = false;
  let playbackWindowEnd = 0;
  let playbackAttempts = 0;
  const activeTurns = new Set();
  let turnWindow = 0;
  let totalTurns = 0;
  const workspaceTurns = new Map();

  function allowSession(address) {
    const elapsed = performance.now();
    if (elapsed >= sessionWindowEnd) {
      sessionWindowEnd = elapsed + DEMO_SESSION_RATE.windowMs;
      sessionTotal = 0;
      sessionRate.clear();
    }
    const count = sessionRate.get(address) ?? 0;
    if (count >= DEMO_SESSION_RATE.perAddress || sessionTotal >= DEMO_SESSION_RATE.process) {
      throw new HttpError(429, 'slow_down', 'Wait a minute before creating another demo workspace.');
    }
    sessionRate.set(address, count + 1);
    sessionTotal += 1;
  }

  async function playLocalSpeech(request, response, language) {
    const now = performance.now();
    if (now >= playbackWindowEnd) {
      playbackWindowEnd = now + LOCAL_PLAYBACK_RATE.windowMs;
      playbackAttempts = 0;
    }
    if (playbackActive || playbackAttempts >= LOCAL_PLAYBACK_RATE.attempts) {
      throw new HttpError(429, 'speech_busy', 'Local playback is busy. Try again in a moment.');
    }
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    response.once('close', disconnect);
    playbackActive = true;
    try {
      const text = await readPlaybackText(request);
      if (controller.signal.aborted || response.destroyed) return;
      playbackAttempts += 1;
      let wav;
      try {
        wav = await localSpeech.synthesize({ text, language, signal: controller.signal });
        if (!(wav instanceof Uint8Array) || wav.byteLength < 44 || wav.byteLength > LOCAL_PLAYBACK_AUDIO_LIMIT) throw new Error();
      } catch {
        if (controller.signal.aborted || response.destroyed) return;
        throw new HttpError(503, 'speech_unavailable', 'Local playback is unavailable.');
      }
      if (controller.signal.aborted || response.destroyed) return;
      response.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.byteLength, 'Cache-Control': 'no-store' });
      return response.end(wav);
    } finally {
      playbackActive = false;
      response.off('close', disconnect);
    }
  }

  async function localSpeechRoute(request, response, { pathname, search }) {
    const playback = pathname === LOCAL_PLAYBACK_PATH;
    if (!speechConsent || (playback && !playbackEnabled)) throw new HttpError(404, 'not_found', 'API endpoint not found.');
    const origin = localSpeechOrigin(request);
    if (!origin) throw new HttpError(403, 'origin_denied', 'Open the demo at its literal loopback address.');
    checkOrigin(request, origin, request.method !== 'GET');
    const language = search ? /^\?language=([a-z]+)$/u.exec(search)?.[1] : 'en';
    if ((search && (!localVoice || request.method !== 'POST')) ||
        (!speechLanguages.includes(language) && (playback || language !== 'auto'))) {
      throw new HttpError(400, 'invalid_speech_options', 'Choose one available speech language.');
    }
    if (request.method === 'GET' && !playback) return json(response, 200, { enabled: true, consentId: speechConsent });
    if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', playback ? 'Use POST.' : 'Use GET or POST.');
    if (request.headers['x-medicall-speech-consent'] !== speechConsent) {
      throw new HttpError(409, 'speech_consent_required', 'Enable the current local speech preview again.');
    }
    if (playback) return playLocalSpeech(request, response, language);
    const window = Math.floor(Date.now() / 60_000);
    if (speechWindow !== window) {
      speechWindow = window;
      speechAttempts = 0;
    }
    if (speechActive || speechAttempts >= 12) {
      throw new HttpError(429, 'speech_busy', 'Local speech is busy. Try again or type your message.');
    }
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    response.once('close', disconnect);
    speechActive = true;
    try {
      const audio = await readLocalAudio(request);
      if (controller.signal.aborted) return;
      speechAttempts += 1;
      let result;
      try {
        result = await localSpeech.transcribe({ audio, language, signal: controller.signal });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error?.code === 'LOCAL_SPEECH_INVALID_AUDIO') {
          throw new HttpError(400, 'invalid_audio', 'Record a short message and try again.');
        }
        throw new HttpError(503, 'speech_unavailable', 'Local transcription is unavailable. Try again or type your message.');
      }
      if (controller.signal.aborted) return;
      if (typeof result?.text !== 'string' || result.text.length > 500) {
        throw new HttpError(503, 'speech_unavailable', 'Local transcription is unavailable. Try again or type your message.');
      }
      return json(response, 200, { text: result.text.trim() });
    } finally {
      speechActive = false;
      response.off('close', disconnect);
    }
  }

  async function answerTurn(request, response, session) {
    if (!preview) throw new HttpError(503, 'receptionist_disabled', 'The guided receptionist is available without AI.');
    checkOrigin(request, publicOrigin, true);
    const { synthetic, consentId, ...turn } = await readObject(request);
    if (synthetic !== true) throw new HttpError(400, 'synthetic_consent_required', 'Opt in to sending fictional demo prompts.');
    if (consentId !== preview.consentId) throw new HttpError(409, 'ai_consent_changed', 'Review the current AI disclosure before opting in.');
    if (typeof turn.message === 'string' && /[a-f0-9]{32}/iu.test(turn.message)) {
      throw new HttpError(400, 'booking_code_in_message', 'Enter booking codes only in Manage demo booking.');
    }
    if (response.destroyed) return;
    const window = Math.floor(Date.now() / 60_000);
    if (turnWindow !== window) {
      turnWindow = window;
      totalTurns = 0;
      workspaceTurns.clear();
    }
    const count = workspaceTurns.get(session) ?? 0;
    if (activeTurns.has(session) || activeTurns.size >= 4 || count >= 8 || totalTurns >= 30) {
      throw new HttpError(429, 'receptionist_busy', 'Use the guided receptionist or try again in a minute.');
    }
    workspaceTurns.set(session, count + 1);
    totalTurns += 1;
    activeTurns.add(session);
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    response.once('close', disconnect);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      const result = await receptionist.respond(session, turn, signal);
      if (!response.destroyed) return json(response, 200, result);
    } finally {
      response.off('close', disconnect);
      activeTurns.delete(session);
    }
  }

  async function reviewAction(request, response, session, operation) {
    checkOrigin(request, publicOrigin, true);
    const { synthetic, conversationId, ...fields } = await readObject(request);
    if (synthetic !== true) throw new HttpError(400, 'synthetic_consent_required', 'Use fictional details only in this demo.');
    const expected = REVIEW_FIELDS[operation];
    const hasDuration = operation === 'confirm' && Object.hasOwn(fields, 'durationSeconds');
    if (Object.keys(fields).length !== expected.length + Number(hasDuration) || !expected.every((key) => Object.hasOwn(fields, key))) {
      throw new HttpError(400, 'invalid_action_request', 'Send only the required review fields.');
    }
    if (response.destroyed) return;
    if (operation === 'propose') {
      return json(response, 200, { proposal: confirmedActions.propose(session, conversationId, fields.action, fields.details) });
    }
    if (operation === 'confirm') {
      if (fields.confirmed !== true) throw new HttpError(400, 'confirmation_required', 'Explicitly confirm the reviewed details.');
      return json(response, 200, confirmedActions.confirmWithCode(session, conversationId, fields.proposalId, fields.durationSeconds));
    }
    if (operation === 'discard') {
      return json(response, 200, { discarded: confirmedActions.discard(session, conversationId, fields.proposalId) });
    }
    return json(response, 200, { reset: confirmedActions.reset(session, conversationId) });
  }

  async function voiceRoute(request, response, session, pathname) {
    const origin = localSpeechOrigin(request);
    if (pathname === '/api/voice/status' && request.method === 'GET') {
      if (!origin || !localVoice) return json(response, 200, { configured: false });
      checkOrigin(request, origin);
      return json(response, 200, { configured: true, languages: conversationLanguages, speechConsent: speechConsent ?? null, playback: Boolean(playbackEnabled) });
    }
    if (!localVoice || !origin) throw new HttpError(404, 'voice_disabled', 'Local voice is not enabled at this address.');
    if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Use POST.');
    checkOrigin(request, origin, true);
    const { synthetic, ...input } = await readObject(request);
    if (synthetic !== true) throw new HttpError(400, 'synthetic_consent_required', 'Use fictional details only in this workspace.');
    if (response.destroyed) return;
    if (pathname === '/api/voice/reset') {
      if (Object.keys(input).length !== 1) throw new HttpError(400, 'invalid_voice_turn', 'Send only a conversation ID.');
      localVoice.reset(session, input.conversationId);
      return json(response, 200, { reset: true });
    }
    const control = new AbortController();
    const disconnect = () => control.abort();
    response.once('close', disconnect);
    try {
      const signal = AbortSignal.any([control.signal, AbortSignal.timeout(30_000)]);
      const answer = await localVoice.turn(session, input, signal);
      if (!response.destroyed) return json(response, 200, answer);
    } catch (error) {
      if (response.destroyed) return;
      if (error?.name === 'TimeoutError') throw new HttpError(504, 'voice_timeout', 'The local model timed out. Try again.');
      if (error?.name === 'AbortError') throw new HttpError(409, 'voice_interrupted', 'The voice conversation was interrupted.');
      throw error;
    } finally {
      response.off('close', disconnect);
    }
  }

  async function manageBooking(request, response, session, operation) {
    checkOrigin(request, publicOrigin, true);
    const { synthetic, ...fields } = await readObject(request);
    if (synthetic !== true) throw new HttpError(400, 'synthetic_consent_required', 'Use fictional details only in this demo.');
    const expected = BOOKING_FIELDS[operation];
    if (Object.keys(fields).length !== expected.length || !expected.every((key) => Object.hasOwn(fields, key))) {
      throw new HttpError(400, 'invalid_action_request', 'Send only the required booking fields.');
    }
    if (response.destroyed) return;
    const { code, conversationId, proposalId, change } = fields;
    if (operation === 'lookup') return json(response, 200, { appointment: bookingManagement.lookup(session, code) });
    if (operation === 'propose') return json(response, 200, { review: bookingManagement.propose(session, conversationId, code, change) });
    if (operation === 'discard') return json(response, 200, { discarded: bookingManagement.discard(session, conversationId, proposalId) });
    if (fields.confirmed !== true) throw new HttpError(400, 'confirmation_required', 'Explicitly confirm the reviewed change.');
    return json(response, 200, { appointment: bookingManagement.confirm(session, conversationId, proposalId) });
  }

  async function authorizedStaffRoute(request, response, { pathname, searchParams }, address, audit) {
    if (!staffAccess) throw new HttpError(404, 'not_found', 'API endpoint not found.');
    const { auth, clinics } = staffAccess;
    const { method } = request;
    checkOrigin(request, publicOrigin, method !== 'GET');
    const route = pathname.slice('/api/staff'.length);
    const token = staffCookieToken(request);
    if (method === 'POST' && route === '/login') {
      const body = await readObject(request);
      if (Object.keys(body).length !== 2 || !Object.hasOwn(body, 'username') || !Object.hasOwn(body, 'password')) {
        throw new HttpError(400, 'invalid_credentials_body', 'Send only username and password.');
      }
      const login = await auth.login(body, address);
      if (!login || !clinics.has(login.staff.workspaceKey)) {
        if (login) auth.logout(login.token);
        throw new HttpError(401, 'staff_login_failed', 'Unable to sign in. Check your details or try again later.');
      }
      if (audit) audit.staff = login.staff;
      response.setHeader('Set-Cookie', `${staffCookieName}=${login.token}; ${staffCookieAttributes}; Max-Age=28800`);
      return json(response, 200, { staff: login.staff });
    }
    if (method === 'POST' && route === '/logout') {
      if (Object.keys(await readObject(request)).length) throw new HttpError(400, 'invalid_body', 'Send an empty JSON object.');
      const staff = audit && auth.get(token);
      const revoked = auth.logout(token);
      if (staff && revoked && clinics.has(staff.workspaceKey)) audit.staff = staff;
      response.setHeader('Set-Cookie', `${staffCookieName}=; ${staffCookieAttributes}; Max-Age=0`);
      return json(response, 200, { signedOut: true });
    }

    function requireStaff() {
      const staff = auth.get(token);
      const clinic = staff && clinics.get(staff.workspaceKey);
      if (audit) audit.staff = undefined;
      if (!clinic || (staff.role !== 'admin' && staff.role !== 'staff')) {
        throw new HttpError(401, 'staff_session_required', 'Sign in to the staff workspace.');
      }
      if (audit) audit.staff = staff;
      return { staff, clinic };
    }

    const { staff, clinic } = requireStaff();
    if (method === 'GET' && route === '/session') return json(response, 200, { staff });
    if (method === 'GET' && route === '/overview') {
      const { calls, ...overview } = clinic.overview();
      return json(response, 200, overview);
    }
    if (method === 'GET' && route === '/calls') {
      if (staff.role !== 'admin') throw new HttpError(403, 'staff_role_denied', 'Call history requires a clinic administrator.');
      return json(response, 200, { calls: clinic.overview().calls });
    }
    if (method === 'GET' && route === '/availability') {
      return json(response, 200, clinic.availability({ doctorId: searchParams.get('doctorId'), date: searchParams.get('date') }));
    }
    if (method === 'POST' && (route === '/appointments' || route === '/callbacks')) {
      const body = await readStaffCreation(request);
      const active = requireStaff().clinic;
      return route === '/appointments'
        ? json(response, 201, { appointment: active.book(body) })
        : json(response, 201, { callback: active.createCallback(body) });
    }
    const mutation = method === 'PATCH' && STAFF_MUTATION.exec(route);
    if (mutation) {
      const [, resource, id] = mutation;
      const body = await readObject(request);
      const active = requireStaff().clinic;
      if (resource === 'callbacks') return json(response, 200, { callback: active.completeCallback(id, body) });
      const appointment = active.changeAppointment(id, body);
      if (audit) audit.action = appointment.status === 'cancelled' ? 'appointment.cancel' : 'appointment.reschedule';
      return json(response, 200, { appointment });
    }
    throw new HttpError(404, 'not_found', 'API endpoint not found.');
  }

  async function staffRoute(request, response, url, address) {
    if (!staffAudit) return authorizedStaffRoute(request, response, url, address);
    const route = url.pathname.slice('/api/staff'.length);
    const mutation = request.method === 'PATCH' && STAFF_MUTATION.exec(route);
    const action = mutation ? (mutation[1] === 'appointments' ? 'appointment.update' : 'callback.complete')
      : STAFF_AUDIT_ACTIONS.get(`${request.method} ${route}`);
    if (!action) return authorizedStaffRoute(request, response, url, address);

    const audit = { action };
    let status;
    try {
      const result = await authorizedStaffRoute(request, response, url, address, audit);
      status = response.statusCode;
      return result;
    } catch (error) {
      status = response.destroyed || (request.destroyed && !request.complete) ? 499
        : error instanceof HttpError || error instanceof DataError ? error.status : 500;
      throw error;
    } finally {
      staffAudit(audit.action, status, audit.staff);
    }
  }

  const server = createServer({ headersTimeout: 10000, requestTimeout: 20000, ...(trustedProxy ? { maxHeaderSize: 16 * 1024 } : {}) }, async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    try {
      const url = new URL(request.url, 'http://localhost');
      const { pathname, searchParams } = url;
      const method = request.method;
      if (method === 'GET' && pathname === '/api/health') {
        try {
          store.hasSession(HEALTH_PROBE_SESSION);
          if (staffAudit && staffAuditReady && !staffAuditReady()) return json(response, 503, { status: 'unavailable' });
        } catch {
          return json(response, 503, { status: 'unavailable' });
        }
        return json(response, 200, { status: 'ok' });
      }

      const address = trustedProxy ? trustedProxy(request) : request.socket.remoteAddress;
      if (trustedProxy && !address) throw new HttpError(403, 'proxy_required', 'Open Medicall through its configured HTTPS proxy.');
      if (!pathname.startsWith('/api/')) return await servePage(request, response, pathname, distRoot);

      if (pathname === '/api/staff' || pathname.startsWith('/api/staff/')) {
        return await staffRoute(request, response, url, address);
      }

      checkOrigin(request, publicOrigin);
      const current = cookieSession(request);
      const session = current && store.hasSession(current) ? current : null;
      if (method === 'POST' && pathname === '/api/session') {
        await readObject(request);
        if (!session) {
          allowSession(address);
          const token = randomBytes(32).toString('hex');
          store.createSession(digest(token));
          response.setHeader('Set-Cookie', `medicall_demo=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${SESSION_AGE}${secure}`);
        }
        return json(response, 200, { demo: true });
      }
      if (!session) throw new HttpError(401, 'demo_session_required', 'Start or reload your demo workspace.');

      if (pathname === LOCAL_SPEECH_PATH || pathname === LOCAL_PLAYBACK_PATH) return await localSpeechRoute(request, response, url);
      if (pathname === '/api/voice/status' || pathname === '/api/voice/turn' || pathname === '/api/voice/reset') return await voiceRoute(request, response, session, pathname);
      if (method === 'GET' && pathname === '/api/receptionist') return json(response, 200, { enabled: Boolean(preview) });
      if (method === 'POST' && pathname === '/api/receptionist/turn') return await answerTurn(request, response, session);
      const review = method === 'POST' && REVIEW_ROUTE.exec(pathname);
      if (review) return await reviewAction(request, response, session, review[1]);
      const booking = method === 'POST' && BOOKING_ROUTE.exec(pathname);
      if (booking) return await manageBooking(request, response, session, booking[1]);
      if (method === 'GET' && pathname === '/api/overview') return json(response, 200, store.overview(session));
      if (method === 'GET' && pathname === '/api/clinic') {
        const localSpeechPreview = speechConsent && localSpeechOrigin(request)
          ? { consentId: speechConsent, ...(playbackEnabled && { playback: true }) } : undefined;
        return json(response, 200, { ...store.directory(), aiAvailable: Boolean(preview), aiPreview: preview, localSpeechPreview });
      }
      if (method === 'GET' && pathname === '/api/availability') {
        return json(response, 200, store.availability(session, { doctorId: searchParams.get('doctorId'), date: searchParams.get('date') }));
      }
      if (method === 'POST' && pathname === '/api/appointments') {
        return json(response, 201, { appointment: store.book(session, await readStaffCreation(request)) });
      }
      if (method === 'POST' && pathname === '/api/callbacks') {
        return json(response, 201, { callback: store.createCallback(session, await readStaffCreation(request)) });
      }
      if (method === 'POST' && pathname === '/api/calls') {
        return json(response, 201, { call: store.recordCall(session, await readObject(request)) });
      }
      const mutation = /^\/api\/(appointments|callbacks)\/([a-z\d-]{1,80})$/iu.exec(pathname);
      if (method === 'PATCH' && mutation) {
        const [, resource, id] = mutation;
        const body = await readObject(request);
        if (resource === 'appointments') return json(response, 200, { appointment: store.changeAppointment(session, id, body) });
        return json(response, 200, { callback: store.completeCallback(session, id, body) });
      }
      throw new HttpError(404, 'not_found', 'API endpoint not found.');
    } catch (error) {
      if (response.destroyed || (request.destroyed && !request.complete)) return;
      if (error instanceof HttpError || error instanceof DataError) {
        if (error.status === 413 || error.status === 415) response.setHeader('Connection', 'close');
        return json(response, error.status, { error: error.message, code: error.code });
      }
      if (error instanceof URIError) return json(response, 400, { error: 'Invalid URL.', code: 'invalid_url' });
      console.error('Unexpected Medicall request error.');
      return json(response, 500, { error: 'The demo could not finish this request.', code: 'internal_error' });
    }
  });
  if (trustedProxy) server.maxHeadersCount = 0;
  return server;
}
