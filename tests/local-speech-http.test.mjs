import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { openStore } from '../server/data.mjs';
import { createApp } from '../server/http.mjs';
import { createLocalSpeechProvider } from '../server/voice/local.mjs';

const route = '/api/speech/local';
const playbackRoute = `${route}/playback`;
const utterance = 'What are the clinic hours?';

async function fixture(context, options = {}) {
  const store = openStore(':memory:');
  const app = createApp({ store, ...options });
  await new Promise((resolve, reject) => app.listen(0, '127.0.0.1', resolve).once('error', reject));
  context.after(async () => {
    app.closeAllConnections();
    await new Promise((resolve) => app.close(resolve));
    store.close();
  });
  const origin = `http://127.0.0.1:${app.address().port}`;
  const response = await fetch(`${origin}/api/session`, {
    method: 'POST', headers: { origin: options.publicOrigin ?? origin, 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const request = (path, options = {}) => fetch(`${origin}${path}`, {
    ...options, headers: { cookie, ...options.headers },
  });
  return { origin, cookie, request };
}

const fakeWav = Buffer.alloc(64);

async function allowedHeaders({ request, origin }, playback = false) {
  const response = await request(route);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const preview = await response.json();
  assert.match(preview.consentId, /^[a-f\d-]{36}$/u);
  assert.deepEqual(preview, { enabled: true, consentId: preview.consentId });
  const clinic = await request('/api/clinic');
  assert.equal(clinic.status, 200);
  assert.deepEqual((await clinic.json()).localSpeechPreview, { consentId: preview.consentId, ...(playback && { playback: true }) });
  return { origin, 'content-type': 'audio/wav', 'x-medicall-speech-consent': preview.consentId };
}

test('local speech is hidden by default and cannot be published with a public origin', async (context) => {
  const defaultApp = await fixture(context);
  const publicApp = await fixture(context, {
    publicOrigin: 'https://demo.example', localSpeech: { transcribe: () => assert.fail('No public audio inference') },
  });
  for (const { request } of [defaultApp, publicApp]) {
    assert.equal((await (await request('/api/clinic')).json()).localSpeechPreview, undefined);
    assert.equal((await request(route)).status, 404);
    assert.equal((await request(route, { method: 'POST', body: fakeWav })).status, 404);
  }
});

test('local speech requires a demo session, exact origin, literal loopback Host, and current consent', async (context) => {
  const app = await fixture(context, { localSpeech: { transcribe: () => assert.fail('Denied audio reached the provider') } });
  const headers = await allowedHeaders(app);
  assert.equal((await fetch(`${app.origin}${route}`, { method: 'POST', headers, body: fakeWav })).status, 401);
  for (const [override, status] of [
    [{ origin: 'https://foreign.example' }, 403], [{ origin: undefined }, 403],
    [{ 'x-medicall-speech-consent': 'old' }, 409], [{ 'content-type': 'application/json' }, 415],
    [{ 'content-encoding': 'gzip' }, 415],
  ]) {
    const replaced = { ...headers, ...override };
    if (!replaced.origin) delete replaced.origin;
    assert.equal((await app.request(route, { method: 'POST', headers: replaced, body: fakeWav })).status, status);
  }
  const spoofed = await new Promise((resolve, reject) => {
    const request = httpRequest(`${app.origin}${route}`, { method: 'POST', headers: {
      ...headers, cookie: app.cookie, host: 'foreign.example', origin: 'http://foreign.example', 'content-length': fakeWav.length,
    } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.once('error', reject);
    request.end(fakeWav);
  });
  assert.equal(spoofed, 403);
});

test('local speech passes only bounded English WAV to the provider and never logs or books', async (context) => {
  let calls = 0;
  const app = await fixture(context, { localSpeech: { async transcribe({ audio, language, signal }) {
    calls += 1;
    assert.deepEqual(audio, fakeWav);
    assert.equal(language, 'en');
    assert.ok(signal instanceof AbortSignal);
    return { text: utterance, metadata: 'not exposed' };
  } } });
  const headers = await allowedHeaders(app);
  const before = await (await app.request('/api/overview')).json();
  const oversize = await app.request(route, { method: 'POST', headers, body: Buffer.alloc(384_045) });
  assert.equal(oversize.status, 413);
  const response = await app.request(route, { method: 'POST', headers, body: fakeWav });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: utterance });
  const after = await (await app.request('/api/overview')).json();
  assert.deepEqual(after, before);
  assert.equal(calls, 1);
});

test('local speech rejects parallel work and sanitizes provider failures', async (context) => {
  const { promise: entered, resolve: enter } = Promise.withResolvers();
  const { promise: held, resolve: release } = Promise.withResolvers();
  const app = await fixture(context, { localSpeech: { async transcribe() {
    enter();
    await held;
    throw new Error('private upstream payload');
  } } });
  const headers = await allowedHeaders(app);
  const first = app.request(route, { method: 'POST', headers, body: fakeWav });
  await entered;
  try {
    const parallel = await app.request(route, { method: 'POST', headers, body: fakeWav });
    assert.equal(parallel.status, 429);
  } finally {
    release();
  }
  const failed = await first;
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).code, 'speech_unavailable');
});

test('startup rejects local speech on a non-loopback listener or behind public HTTPS', () => {
  for (const [host, publicOrigin] of [['0.0.0.0', ''], ['127.0.0.1', 'https://hosted.example']]) {
    const child = spawnSync(process.execPath, ['server/index.mjs'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, DB_PATH: ':memory:', HOST: host, PORT: '65535', PUBLIC_ORIGIN: publicOrigin,
        MEDICALL_LOCAL_SPEECH_URL: 'http://127.0.0.1:8765', MEDICALL_AI_MODE: 'off', RENDER: '',
        MEDICALL_STAFF_ACCOUNTS_FILE: '', MEDICALL_STAFF_CLINICS_FILE: '' },
      encoding: 'utf8', timeout: 2_000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1);
    assert.match(child.stderr, /Local speech preview requires a loopback-only Node server/u);
  }
});

async function currentPlaybackHeaders(app) {
  const preview = await (await app.request(route)).json();
  return { origin: app.origin, 'content-type': 'application/json', 'x-medicall-speech-consent': preview.consentId };
}

function play(app, headers, text = utterance, options = {}) {
  return app.request(playbackRoute, { method: 'POST', headers, body: JSON.stringify({ text }), ...options });
}

function rawPlayback(app, headers, body) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(`${app.origin}${playbackRoute}`, { method: 'POST', headers: { cookie: app.cookie, ...headers } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.once('error', reject);
    request.write(body);
    request.end();
  });
}

const playbackWav = Buffer.from('524946462600000057415645666d74201000000001000100803e0000007d00000200100064617461020000000000', 'hex');

test('local playback is only advertised and routed when the loopback preview supports synthesis', async (context) => {
  const synthesize = () => assert.fail('Denied text reached the provider');
  const defaultApp = await fixture(context);
  const transcribeOnly = await fixture(context, { localSpeech: { transcribe: () => {} } });
  const publicApp = await fixture(context, { publicOrigin: 'https://demo.example', localSpeech: { synthesize } });
  for (const app of [defaultApp, transcribeOnly, publicApp]) {
    const preview = (await (await app.request('/api/clinic')).json()).localSpeechPreview;
    assert.equal(preview?.playback, undefined);
    const origin = app === publicApp ? 'https://demo.example' : app.origin;
    assert.equal((await play(app, { origin, 'x-medicall-speech-consent': preview?.consentId ?? 'unused' })).status, 404);
  }
  const localApp = await fixture(context, { localSpeech: { synthesize } });
  await allowedHeaders(localApp, true);
  assert.equal((await (await localApp.request('/api/overview')).json()).localSpeechPreview, undefined);
});

test('local playback requires a demo session, exact loopback origin and Host, and current consent', async (context) => {
  let calls = 0;
  const app = await fixture(context, { localSpeech: { synthesize: () => { calls += 1; return playbackWav; } } });
  const headers = await currentPlaybackHeaders(app);
  const body = JSON.stringify({ text: utterance });
  assert.equal((await fetch(`${app.origin}${playbackRoute}`, { method: 'POST', headers, body })).status, 401);
  for (const [changes, status] of [
    [{ origin: 'https://foreign.example' }, 403], [{ origin: null }, 403], [{ 'sec-fetch-site': 'same-site' }, 403],
    [{ 'x-medicall-speech-consent': 'old' }, 409], [{ 'x-medicall-speech-consent': null }, 409],
  ]) {
    const replaced = { ...headers, ...changes };
    for (const key of Object.keys(replaced)) if (replaced[key] === null) delete replaced[key];
    assert.equal((await play(app, replaced)).status, status);
  }
  assert.equal(await rawPlayback(app, { ...headers, host: 'foreign.example', origin: 'http://foreign.example' }, body), 403);
  assert.equal((await app.request(playbackRoute)).status, 405);
  assert.equal((await app.request(`${playbackRoute}?language=hi`, { method: 'POST', headers, body })).status, 400);
  assert.equal(calls, 0);
});

test('local playback rejects invalid JSON, text and oversized request bodies before synthesis', async (context) => {
  let calls = 0;
  const app = await fixture(context, { localSpeech: { synthesize: () => { calls += 1; return playbackWav; } } });
  const headers = await currentPlaybackHeaders(app);
  for (const body of [
    '{"text":', '[]', '{}', '{"text":123}', '{"text":"ok","language":"hi"}', '{"text":"one","text":"two"}',
    '\ufeff{"text":"ok"}',
    ...['', ' \t\r\n\u0085\u00a0', 'no\u0000', 'no\u000b', 'no\u001f', '\ud800', '\udc00', '\u{1f642}'.repeat(501)]
      .map((text) => JSON.stringify({ text })),
    Buffer.from('7b2274657874223a22c328227d', 'hex'),
  ]) {
    const response = await play(app, headers, utterance, { body });
    assert.equal(response.status, 400);
  }
  for (const override of [{ 'content-type': 'text/plain' }, { 'content-encoding': 'gzip' }]) {
    assert.equal((await play(app, { ...headers, ...override })).status, 415);
  }
  const oversize = `${' '.repeat(4096)}{"text":"ok"}`;
  assert.equal((await play(app, headers, utterance, { body: oversize })).status, 413);
  assert.equal(await rawPlayback(app, headers, oversize), 413);
  assert.equal(calls, 0);
});

test('local playback uses English synthesis, sends validated WAV without caching, and leaves workspace state unchanged', async (context) => {
  const requests = [];
  const app = await fixture(context, { localSpeech: createLocalSpeechProvider({
    async fetchImpl(url, { body, method, signal }) {
      requests.push({ path: new URL(url).pathname, method, body: JSON.parse(body), signal });
      return new Response(playbackWav, { headers: { 'content-type': 'audio/wav' } });
    },
  }) });
  const headers = await currentPlaybackHeaders(app);
  const before = await (await app.request('/api/overview')).json();
  const text = `\t${'\u{1f642}'.repeat(497)}\r\n`;
  const response = await play(app, headers, text);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'audio/wav');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-length'), String(playbackWav.length));
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), playbackWav);
  assert.equal(requests.length, 1);
  const [{ signal, ...request }] = requests;
  assert.deepEqual(request, { path: '/synthesize', method: 'POST', body: { text, language: 'en' } });
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(await (await app.request('/api/overview')).json(), before);
});

test('local playback sanitizes provider failures and never sends oversized or invalid audio', async (context) => {
  let audio = Buffer.alloc(64, 'private upstream payload');
  const adapter = createLocalSpeechProvider({
    fetchImpl: async () => new Response(audio, { headers: { 'content-type': 'audio/wav' } }),
  });
  const app = await fixture(context, { localSpeech: { synthesize(input) {
    if (input.text === 'Oversized result.') return Buffer.alloc(44 + 30 * 48_000 * 2 + 1);
    if (input.text === 'Adapter failure.') throw new Error('private upstream payload');
    return adapter.synthesize(input);
  } } });
  const headers = await currentPlaybackHeaders(app);
  for (const text of [utterance, 'Oversized result.', 'Adapter failure.']) {
    const response = await play(app, headers, text);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    assert.equal(result.code, 'speech_unavailable');
    assert.doesNotMatch(result.error, /private upstream payload/u);
  }
  audio = playbackWav;
  assert.equal((await play(app, headers)).status, 200);
});

test('local playback has its own concurrency limit and cancels synthesis on disconnect', { timeout: 5_000 }, async (context) => {
  const { promise: transcriptionStarted, resolve: startTranscription } = Promise.withResolvers();
  const { promise: transcriptionHeld, resolve: releaseTranscription } = Promise.withResolvers();
  const { promise: playbackStarted, resolve: startPlayback } = Promise.withResolvers();
  const { promise: playbackCancelled, resolve: cancelPlayback } = Promise.withResolvers();
  const app = await fixture(context, { localSpeech: {
    async transcribe() {
      startTranscription();
      await transcriptionHeld;
      return { text: utterance };
    },
    synthesize: createLocalSpeechProvider({ async fetchImpl(_url, { body, signal }) {
      if (JSON.parse(body).text === utterance) {
        startPlayback();
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        cancelPlayback();
      }
      return new Response(playbackWav, { headers: { 'content-type': 'audio/wav' } });
    } }).synthesize,
  } });
  const headers = await currentPlaybackHeaders(app);
  const transcribe = () => app.request(route, { method: 'POST', headers: { ...headers, 'content-type': 'audio/wav' }, body: fakeWav });
  const transcription = transcribe();
  const controller = new AbortController();
  try {
    await transcriptionStarted;
    const first = play(app, headers, utterance, { signal: controller.signal });
    await Promise.race([playbackStarted, first.then((response) => assert.fail(`Playback returned ${response.status} before synthesis.`))]);
    assert.equal((await play(app, headers, 'Another reply.')).status, 429);
    assert.equal((await transcribe()).status, 429);
    controller.abort();
    await assert.rejects(first, { name: 'AbortError' });
    await playbackCancelled;
    assert.equal((await play(app, headers, 'Another reply.')).status, 200);
  } finally {
    controller.abort();
    releaseTranscription();
    await transcription;
  }
});

test('local playback rate limits synthesis independently of the transcription budget', async (context) => {
  let calls = 0;
  const app = await fixture(context, { localSpeech: {
    transcribe: () => ({ text: utterance }),
    synthesize: () => { calls += 1; return playbackWav; },
  } });
  const headers = await currentPlaybackHeaders(app);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const response = await play(app, headers);
    assert.equal(response.status, 200);
    await response.arrayBuffer();
  }
  const throttled = await play(app, headers);
  assert.equal(throttled.status, 429);
  assert.equal((await throttled.json()).code, 'speech_busy');
  assert.equal(calls, 8);
  const transcription = await app.request(route, { method: 'POST', headers: { ...headers, 'content-type': 'audio/wav' }, body: fakeWav });
  assert.equal(transcription.status, 200);
  assert.deepEqual(await transcription.json(), { text: utterance });
});
