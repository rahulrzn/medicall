import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataError } from './data.mjs';

const BODY_LIMIT = 4096;
const SESSION_AGE = 7 * 24 * 60 * 60;
const DEFAULT_DIST = fileURLToPath(new URL('../dist/', import.meta.url));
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

function readObject(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    request.resume();
    throw new HttpError(415, 'content_type', 'Send a JSON object.');
  }
  const tooLarge = new HttpError(413, 'body_too_large', 'This request exceeds the demo size limit.');
  if (Number(request.headers['content-length']) > BODY_LIMIT) {
    request.resume();
    throw tooLarge;
  }
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) reject(tooLarge);
      else chunks.push(chunk);
    });
    request.once('error', reject);
    request.once('end', () => {
      if (size > BODY_LIMIT) return;
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        resolveBody(value);
      } catch {
        reject(new HttpError(400, 'invalid_json', 'Send a valid JSON object.'));
      }
    });
  });
}

function digest(token) {
  return createHash('sha256').update(token).digest('hex');
}

function cookieSession(request) {
  const cookie = /(?:^|;\s*)medicall_demo=([a-f0-9]{64})(?:;|$)/u.exec(request.headers.cookie ?? '');
  return cookie ? digest(cookie[1]) : null;
}

function checkOrigin(request, publicOrigin) {
  const origin = request.headers.origin;
  if (request.headers['sec-fetch-site'] === 'cross-site' || (origin && origin !== (publicOrigin || `http://${request.headers.host}`))) {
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

export function createApp({ store, dist = DEFAULT_DIST, publicOrigin }) {
  const distRoot = resolve(dist);
  const secure = publicOrigin ? '; Secure' : '';
  const sessionRate = new Map();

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
      if (method === 'GET' && pathname === '/api/health') return json(response, 200, { status: 'ok' });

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

      if (method === 'GET' && pathname === '/api/overview') return json(response, 200, store.overview(session));
      if (method === 'GET' && pathname === '/api/availability') {
        return json(response, 200, store.availability(session, { doctorId: searchParams.get('doctorId'), date: searchParams.get('date') }));
      }
      if (method === 'POST' && pathname === '/api/appointments') {
        return json(response, 201, { appointment: store.book(session, await readObject(request)) });
      }
      if (method === 'POST' && pathname === '/api/callbacks') {
        return json(response, 201, { callback: store.createCallback(session, await readObject(request)) });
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
      if (error instanceof HttpError || error instanceof DataError) return json(response, error.status, { error: error.message, code: error.code });
      if (error instanceof URIError) return json(response, 400, { error: 'Invalid URL.', code: 'invalid_url' });
      console.error('Unexpected medicall request error:', error?.code ?? error?.name ?? 'unknown');
      return json(response, 500, { error: 'The demo could not finish this request.', code: 'internal_error' });
    }
  });
}
