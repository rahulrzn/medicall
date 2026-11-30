import assert from 'node:assert/strict';

const [, , baseUrl, expectedOrigin] = process.argv;
if (!baseUrl) throw new Error('Usage: node scripts/smoke-render.mjs <base URL> [public HTTPS origin]');
const origin = expectedOrigin ?? new URL(baseUrl).origin;
if (URL.parse(origin)?.origin !== origin || !origin.startsWith('https://')) {
  throw new Error('Provide the exact public HTTPS origin.');
}

async function request(path, status, options) {
  const response = await fetch(new URL(path, baseUrl), {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, status, `${path}: expected ${status}, received ${response.status}`);
  return response;
}

assert.deepEqual(await (await request('/api/health', 200)).json(), { status: 'ok' });
const home = await (await request('/', 200)).text();
assert.match(home, /<title>medicall · Clinic Front Desk<\/title>/u);
const frontendBundle = home.match(/<script\b[^>]*\bsrc="(\/assets\/[^"/]+\.js)"/u)?.[1];
assert.ok(frontendBundle, 'The start page does not reference a built frontend bundle.');
const bundle = await request(frontendBundle, 200);
assert.match(bundle.headers.get('content-type') ?? '', /javascript/u);
await bundle.arrayBuffer();
await request('/api/overview', 401);
await request('/api/staff/overview', 404);
const session = await request('/api/session', 200, {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
});
assert.deepEqual(await session.json(), { demo: true });
const setCookie = session.headers.get('set-cookie') ?? '';
for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Strict']) {
  assert.ok(setCookie.includes(`; ${attribute}`), `Demo cookie lacks ${attribute}`);
}
const headers = { origin, cookie: setCookie.split(';')[0] };
const overview = await request('/api/overview', 200, { headers });
assert.equal(overview.headers.get('cache-control'), 'no-store');
assert.ok((await overview.json()).doctors.length >= 2, 'Fictional clinic directory is empty.');
assert.deepEqual(await (await request('/api/receptionist', 200, { headers })).json(), { enabled: false });
const foreignOrigin = origin === 'https://foreign.example' ? 'https://other.example' : 'https://foreign.example';
const denied = await request('/api/overview', 403, { headers: { ...headers, origin: foreignOrigin } });
assert.equal((await denied.json()).code, 'origin_denied');
assert.equal(denied.headers.get('access-control-allow-origin'), null);
console.log('Hosted demo smoke passed: app, SQLite health, isolated Secure session, origin checks, and disabled previews.');
