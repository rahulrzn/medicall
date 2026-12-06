import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { openStore } from '../server/data.mjs';
import { createApp } from '../server/http.mjs';

const host = '127.0.0.1';
const publicOrigin = 'https://clinic.example.test';
const token = randomBytes(32).toString('hex');
const otherToken = randomBytes(32).toString('hex');
const examples = { primary: '192.0.2.14', secondary: '192.0.2.15' };
const proxyHeaders = (address = examples.primary) => ({ 'x-medicall-proxy-token': token, 'x-medicall-client-ip': address });

async function resolver(options = {}) {
  const { loadTrustedProxy } = await import('../server/trusted-proxy.mjs');
  return loadTrustedProxy({ token, host, publicOrigin, ...options });
}

async function fixture(context, options) {
  const store = openStore(':memory:');
  const app = createApp({ store, publicOrigin, ...options });
  await new Promise((resolve, reject) => app.listen(0, host, resolve).once('error', reject));
  context.after(async () => {
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
    store.close();
  });
  const base = `http://${host}:${app.address().port}`;
  const session = (headers) => fetch(`${base}/api/session`, { method: 'POST', body: '{}', headers: {
    origin: publicOrigin, 'content-type': 'application/json', ...headers,
  } });
  return { app, base, session };
}

test('the trusted listener checks complete header lists within a fixed byte limit', async (context) => {
  const { app } = await fixture(context, { trustedProxy: await resolver() });
  assert.equal(app.maxHeadersCount, 0);
  assert.equal(app.maxHeaderSize, 16 * 1024);
});

test('trusted proxy configuration is opt-in and rejects non-loopback or inexact HTTPS origins', async () => {
  assert.equal(await resolver({ token: '' }), undefined);
  for (const options of [{ host: '0.0.0.0' }, { host: 'localhost' }, { publicOrigin: '' }, { publicOrigin: 'http://clinic.example.test' },
    { publicOrigin: `${publicOrigin}/` }, { token: 'not-a-proxy-secret' }]) {
    await assert.rejects(resolver(options), /MEDICALL_TRUSTED_PROXY_TOKEN/u);
  }
  const child = spawnSync(process.execPath, ['server/index.mjs'], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 2500,
    env: { ...process.env, HOST: '0.0.0.0', PORT: '65535', DB_PATH: ':memory:', PUBLIC_ORIGIN: publicOrigin, RENDER: '',
      MEDICALL_AI_MODE: 'off', MEDICALL_LOCAL_SPEECH_URL: '', MEDICALL_STAFF_ACCOUNTS_FILE: '', MEDICALL_STAFF_CLINICS_FILE: '',
      MEDICALL_STAFF_AUDIT_FILE: '', MEDICALL_TRUSTED_PROXY_TOKEN: token },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 1);
  assert.match(child.stderr, /MEDICALL_TRUSTED_PROXY_TOKEN/u);
  assert.ok(!child.stderr.includes(token));
});

test('trusted proxy validates the transport peer and groups IPv6 and IPv4-mapped addresses for rate limiting', async () => {
  const identify = await resolver();
  const identifyV6 = await resolver({ host: '::1' });
  const request = (client, { remoteAddress = host, localAddress = host } = {}) => ({
    socket: { remoteAddress, localAddress }, headersDistinct: {
      'x-medicall-proxy-token': [token], 'x-medicall-client-ip': [client],
    },
  });
  assert.equal(identify(request(examples.primary)), examples.primary);
  assert.equal(identifyV6(request(examples.primary, { remoteAddress: '::1', localAddress: '::1' })), examples.primary);
  assert.equal(identify(request(examples.primary, { remoteAddress: '127.0.0.2' })), null);
  assert.equal(identify(request(examples.primary, { localAddress: examples.primary })), null);
  for (const mapped of [`::ffff:${examples.primary}`, '::FFFF:C000:020E']) assert.equal(identify(request(mapped)), examples.primary);
  assert.equal(identify(request('2001:DB8:A:B::1')), identify(request('2001:db8:a:b:1:2:3:4')));
  assert.notEqual(identify(request('2001:db8:a:b::1')), identify(request('2001:db8:a:c::1')));
  for (const rejected of ['[::1]', 'fe80::1%eth0', '192.0.2.14:443', '192.0.2.14, 192.0.2.15', 'host.example']) {
    assert.equal(identify(request(rejected)), null);
  }
});

test('configured proxy keeps health probe public but rejects direct, ambiguous, and bad-credential requests', async (context) => {
  const { base, session } = await fixture(context, { trustedProxy: await resolver() });
  assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { status: 'ok' });
  assert.equal((await fetch(base)).status, 403);
  for (const headers of [{}, { ...proxyHeaders(), 'x-medicall-proxy-token': otherToken },
    { ...proxyHeaders(), 'x-medicall-client-ip': `${examples.primary}, ${examples.secondary}` }]) {
    const denied = await session(headers);
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('set-cookie'), null);
    assert.equal((await denied.json()).code, 'proxy_required');
  }
  for (const key of ['x-medicall-proxy-token', 'x-medicall-client-ip']) {
    const status = await new Promise((resolve, reject) => {
      const headers = proxyHeaders();
      headers[key] = [headers[key], headers[key]];
      const call = httpRequest(`${base}/api/clinic`, { headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      call.on('error', reject).end();
    });
    assert.equal(status, 403);
  }
  const wrongOrigin = await session({ ...proxyHeaders(), origin: 'https://elsewhere.example.test' });
  assert.equal(wrongOrigin.status, 403);
  assert.equal((await wrongOrigin.json()).code, 'origin_denied');
  const allowed = await session(proxyHeaders());
  assert.equal(allowed.status, 200);
  assert.match(allowed.headers.get('set-cookie'), /; Secure/u);
});

test('independent proxy client buckets are capped globally and existing workspaces keep working', async (context) => {
  let elapsed = 100;
  context.mock.method(performance, 'now', () => elapsed);
  const { session } = await fixture(context, { trustedProxy: await resolver() });
  let cookie;
  for (let client = 1; client <= 6; client += 1) {
    const address = `192.0.2.${client}`;
    for (let count = 0; count < 40; count += 1) {
      const response = await session(proxyHeaders(address));
      assert.equal(response.status, 200);
      cookie ??= response.headers.get('set-cookie').split(';')[0];
      await response.arrayBuffer();
    }
    const limited = await session({ ...proxyHeaders(`::ffff:${address}`), 'x-forwarded-for': '198.51.100.2' });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).code, 'slow_down');
  }
  assert.equal((await session(proxyHeaders('198.51.100.2'))).status, 429);
  const resumed = await session({ ...proxyHeaders('198.51.100.2'), cookie });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.headers.get('set-cookie'), null);
  elapsed += 59_999;
  assert.equal((await session(proxyHeaders(examples.primary))).status, 429);
  elapsed += 1;
  assert.equal((await session(proxyHeaders('192.0.2.1'))).status, 200);
  assert.equal((await session(proxyHeaders('198.51.100.2'))).status, 200);
});

test('without opt-in the demo ignores all client IP headers and requires no key', async (context) => {
  context.mock.method(performance, 'now', () => 100);
  const { session } = await fixture(context);
  for (let count = 1; count <= 40; count += 1) {
    const allowed = await session({ ...proxyHeaders(`192.0.2.${count}`), 'x-forwarded-for': `198.51.100.${count}` });
    assert.equal(allowed.status, 200);
    await allowed.arrayBuffer();
  }
  const limited = await session({ ...proxyHeaders('192.0.2.41'), 'x-forwarded-for': '198.51.100.41' });
  assert.equal(limited.status, 429);
});

test('staff authentication uses only the trusted address and never receives proxy credentials', async (context) => {
  const addresses = [];
  const auth = { async login(_body, address) { addresses.push(address); return null; } };
  const { base } = await fixture(context, { trustedProxy: await resolver(), staffAccess: { auth, clinics: new Map() } });
  const signIn = (headers) => fetch(`${base}/api/staff/login`, { method: 'POST',
    body: JSON.stringify({ username: 'synthetic-desk', password: 'Fictional request only' }),
    headers: { origin: publicOrigin, 'content-type': 'application/json', ...headers },
  });
  assert.equal((await signIn({ 'x-medicall-client-ip': examples.secondary })).status, 403);
  assert.equal((await signIn(proxyHeaders())).status, 401);
  assert.equal((await signIn(proxyHeaders(examples.secondary))).status, 401);
  assert.deepEqual(addresses, Object.values(examples));
});
