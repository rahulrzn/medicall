import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataError } from './data.mjs';
import { createConfirmedActions } from './ai/confirmed-actions.mjs';
import { reservedBookingRequestId } from './booking-code.mjs';
import { createBookingManagement } from './booking-management.mjs';
import { createStaffAudit } from './auth/audit.mjs';

const BODY_LIMIT = 4096;
const SESSION_AGE = 7 * 24 * 60 * 60;
const HEALTH_PROBE_SESSION = '0'.repeat(64);
const DEFAULT_DIST = fileURLToPath(new URL('../dist/', import.meta.url));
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

async function readObject(request) {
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
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Send a valid JSON object.');
  }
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

async function servePage(request, response, pathname, dist) {
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'method_not_allowed', 'Use GET or HEAD.');
  const file = resolve(dist, `.${pathname === '/' ? '/index.html' : decodeURIComponent(pathname)}`);
  const extension = extname(file);
  if (!file.startsWith(`${dist}${sep}`) || !MIME.has(extension)) throw new HttpError(404, 'not_found', 'Page not found.');
  let content;
  try {
    content = await readFile(file);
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

export function createApp({ store, dist = DEFAULT_DIST, publicOrigin, receptionist, aiPreview, staffAccess, writeStaffAudit }) {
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
  const bookingManagement = createBookingManagement(store);
  const staffAudit = staffAccess && writeStaffAudit && createStaffAudit(writeStaffAudit);
  const sessionRate = new Map();
  const activeTurns = new Set();
  let turnWindow = 0;
  let totalTurns = 0;
  const workspaceTurns = new Map();

  function allowSession(address) {
    const window = Math.floor(Date.now() / 60000);
    for (const [key, entry] of sessionRate) {
      if (entry.window !== window) sessionRate.delete(key);
    }
    const entry = sessionRate.get(address) ?? { window, count: 0 };
    entry.count += 1;
    sessionRate.set(address, entry);
    if (entry.count > 40) throw new HttpError(429, 'slow_down', 'Wait a minute before creating another demo workspace.');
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

  async function authorizedStaffRoute(request, response, { pathname, searchParams }, audit) {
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
      const login = await auth.login(body, request.socket.remoteAddress);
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

  async function staffRoute(request, response, url) {
    if (!staffAudit) return authorizedStaffRoute(request, response, url);
    const route = url.pathname.slice('/api/staff'.length);
    const mutation = request.method === 'PATCH' && STAFF_MUTATION.exec(route);
    const action = mutation ? (mutation[1] === 'appointments' ? 'appointment.update' : 'callback.complete')
      : STAFF_AUDIT_ACTIONS.get(`${request.method} ${route}`);
    if (!action) return authorizedStaffRoute(request, response, url);

    const audit = { action };
    let status;
    try {
      const result = await authorizedStaffRoute(request, response, url, audit);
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

  return createServer({ headersTimeout: 10000, requestTimeout: 20000 }, async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    try {
      const url = new URL(request.url, 'http://localhost');
      const { pathname, searchParams } = url;
      const method = request.method;
      if (!pathname.startsWith('/api/')) return await servePage(request, response, pathname, distRoot);
      if (method === 'GET' && pathname === '/api/health') {
        try {
          store.hasSession(HEALTH_PROBE_SESSION);
        } catch {
          return json(response, 503, { status: 'unavailable' });
        }
        return json(response, 200, { status: 'ok' });
      }

      if (pathname === '/api/staff' || pathname.startsWith('/api/staff/')) {
        return await staffRoute(request, response, url);
      }

      checkOrigin(request, publicOrigin);
      const current = cookieSession(request);
      const session = current && store.hasSession(current) ? current : null;
      if (method === 'POST' && pathname === '/api/session') {
        await readObject(request);
        if (!session) {
          allowSession(request.socket.remoteAddress);
          const token = randomBytes(32).toString('hex');
          store.createSession(digest(token));
          response.setHeader('Set-Cookie', `medicall_demo=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${SESSION_AGE}${secure}`);
        }
        return json(response, 200, { demo: true });
      }
      if (!session) throw new HttpError(401, 'demo_session_required', 'Start or reload your demo workspace.');

      if (method === 'GET' && pathname === '/api/receptionist') return json(response, 200, { enabled: Boolean(preview) });
      if (method === 'POST' && pathname === '/api/receptionist/turn') return await answerTurn(request, response, session);
      const review = method === 'POST' && REVIEW_ROUTE.exec(pathname);
      if (review) return await reviewAction(request, response, session, review[1]);
      const booking = method === 'POST' && BOOKING_ROUTE.exec(pathname);
      if (booking) return await manageBooking(request, response, session, booking[1]);
      if (method === 'GET' && pathname === '/api/overview') return json(response, 200, store.overview(session));
      if (method === 'GET' && pathname === '/api/clinic') {
        return json(response, 200, { ...store.directory(), aiAvailable: Boolean(preview), aiPreview: preview });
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
}
