import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createLocalSpeechProvider } from '../server/voice/local.mjs';

function makeWav({ rate = 16_000, pcm = Buffer.alloc(320, 1), metadata = Buffer.alloc(0) } = {}) {
  const wav = Buffer.alloc(44 + pcm.length + metadata.length);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  metadata.copy(wav, 36);
  wav.write('data', 36 + metadata.length);
  wav.writeUInt32LE(pcm.length, 40 + metadata.length);
  pcm.copy(wav, 44 + metadata.length);
  return wav;
}

function transcribe(provider, input = {}) {
  return provider.transcribe({ audio: makeWav(), language: 'en', ...input });
}

function synthesize(provider, input = {}) {
  return provider.synthesize({ text: 'Synthetic speech.', language: 'en', ...input });
}

async function fixture(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function respond(response, type, body) {
  response.writeHead(200, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  response.end(body);
}

test('rejects non-canonical origins and invalid configuration before transport', () => {
  const fetchImpl = () => assert.fail('must not call transport');
  for (const baseUrl of [null, new URL('http://127.0.0.1'), 'http://127.0.0.1/', 'http://localhost:8765',
    'http://127.0.0.2:8765', 'http://127.1:8765', 'http://0x7f000001:8765', 'http://[::1]:8765',
    'http://%31%32%37.0.0.1:8765', 'https://127.0.0.1:8765', 'http://127.0.0.1:0',
    'http://127.0.0.1:65536', 'http://127.0.0.1:08765', 'http://127.0.0.1:8765/other',
    'http://127.0.0.1:8765/..', 'http://127.0.0.1:8765?', 'http://127.0.0.1:8765#',
    'http://name:private@127.0.0.1:8765', 'http://127.0.0.1:8765\n']) {
    assert.throws(() => createLocalSpeechProvider({ baseUrl, fetchImpl }), { code: 'LOCAL_SPEECH_INVALID_CONFIG' });
  }
  for (const timeoutMs of [0, -1, 1.5, '100', 30_001, Infinity]) {
    assert.throws(() => createLocalSpeechProvider({ timeoutMs, fetchImpl }), { code: 'LOCAL_SPEECH_INVALID_CONFIG' });
  }
  assert.throws(() => createLocalSpeechProvider({ fetchImpl: null }), { code: 'LOCAL_SPEECH_INVALID_CONFIG' });
});

test('posts the exact sidecar wire formats to a loopback HTTP fixture', async (t) => {
  const requests = [];
  const output = makeWav({ rate: 22_050 });
  const baseUrl = await fixture(t, (request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({ url: request.url, method: request.method, headers: request.headers, body: Buffer.concat(chunks) });
      if (request.url === '/transcribe?language=en') respond(response, 'application/json', '{"text":""}');
      else respond(response, 'audio/wav', output);
    });
  });
  const provider = createLocalSpeechProvider({ baseUrl });
  const metadata = Buffer.from('4a554e4b010000000100', 'hex');
  const audio = makeWav({ metadata, pcm: Buffer.alloc(30 * 16_000 * 2) });
  const text = '\u0928\u092e\u0938\u094d\u0924\u0947';
  assert.deepEqual(await transcribe(provider, { audio: new Uint8Array(audio) }), { text: '' });
  assert.deepEqual(await synthesize(provider, { text, language: 'hi' }), output);
  assert.deepEqual(requests.map(({ method, url }) => [method, url]), [
    ['POST', '/transcribe?language=en'], ['POST', '/synthesize'],
  ]);
  assert.deepEqual(requests[0].body, audio);
  assert.deepEqual(JSON.parse(requests[1].body), { text, language: 'hi' });
  assert.deepEqual(requests.map(({ headers }) => headers['content-type']), ['audio/wav', 'application/json']);
  for (const { headers, body } of requests) {
    assert.equal(headers['content-length'], String(body.length));
    assert.equal(headers.host, new URL(baseUrl).host);
    assert.equal(headers.origin, undefined);
  }
});

test('default origin, explicit Host at port 80, and redirect refusal reach injected fetch', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    return Response.json({ text: 'Synthetic transcript.' });
  };
  assert.deepEqual(await transcribe(createLocalSpeechProvider({ fetchImpl })), { text: 'Synthetic transcript.' });
  await transcribe(createLocalSpeechProvider({ baseUrl: 'http://127.0.0.1', fetchImpl }));
  assert.deepEqual(requests.map(({ url }) => url), [
    'http://127.0.0.1:8765/transcribe?language=en', 'http://127.0.0.1/transcribe?language=en',
  ]);
  assert.deepEqual(requests.map(({ options }) => new Headers(options.headers).get('host')), ['127.0.0.1:8765', '127.0.0.1:80']);
  assert.ok(requests.every(({ options }) => options.redirect === 'error'));
});

test('a redirect is never followed and an upstream error never exposes its body', async (t) => {
  const targets = [];
  const baseUrl = await fixture(t, (request, response) => {
    targets.push(request.url);
    if (request.url === '/transcribe?language=en') {
      response.writeHead(307, { Location: '/unexpected' });
      response.end();
    } else {
      response.writeHead(502, { 'Content-Type': 'application/json' });
      response.end('{"error":"private payload"}');
    }
  });
  const provider = createLocalSpeechProvider({ baseUrl });
  await assert.rejects(transcribe(provider), { code: 'LOCAL_SPEECH_UPSTREAM_FAILED' });
  await assert.rejects(synthesize(provider), (error) => {
    assert.equal(error.code, 'LOCAL_SPEECH_UPSTREAM_FAILED');
    assert.doesNotMatch(String(error), /private payload|127\.0\.0\.1/u);
    assert.equal(error.cause, undefined);
    return true;
  });
  assert.deepEqual(targets, ['/transcribe?language=en', '/synthesize']);
});

test('the default transport bypasses the process HTTP proxy', async (t) => {
  let proxyCalls = 0;
  const proxy = await fixture(t, (_request, response) => {
    proxyCalls += 1;
    response.writeHead(502);
    response.end();
  });
  const baseUrl = await fixture(t, (_request, response) => respond(response, 'audio/wav', makeWav({ rate: 22_050 })));
  const moduleUrl = new URL('../server/voice/local.mjs', import.meta.url).href;
  const program = `import { createLocalSpeechProvider } from ${JSON.stringify(moduleUrl)};
    const audio = await createLocalSpeechProvider({ baseUrl: ${JSON.stringify(baseUrl)} }).synthesize({ text: 'Synthetic.', language: 'en' });
    if (!Buffer.isBuffer(audio)) process.exitCode = 1;`;
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', program], {
    env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: '', no_proxy: '' },
    timeout: 5_000,
  });
  assert.equal(proxyCalls, 0);
});

test('rejects malformed or oversized requests and unexposed languages without fetching', async () => {
  let calls = 0;
  const output = makeWav({ rate: 22_050 });
  const provider = createLocalSpeechProvider({ fetchImpl: async () => {
    calls += 1;
    return new Response(output, { headers: { 'Content-Type': 'audio/wav' } });
  } });
  for (const input of [{ language: 'fr' }, { language: undefined }, { language: 'en&extra=true' }, { signal: {} }]) {
    await assert.rejects(transcribe(provider, input), { code: 'LOCAL_SPEECH_INVALID_REQUEST' });
  }
  for (const audio of [[], Buffer.alloc(24), Buffer.alloc(1_000_001), makeWav({ rate: 8_000 }),
    makeWav().subarray(0, 50), makeWav({ pcm: Buffer.alloc(30 * 16_000 * 2 + 2) })]) {
    await assert.rejects(transcribe(provider, { audio }), { code: 'LOCAL_SPEECH_INVALID_AUDIO' });
  }
  for (const input of [{ language: 'fr' }, { language: undefined }, { text: '\u0085' }, { text: '\u0000x' },
    { text: '\ud800' }, { text: '\u{1f642}'.repeat(501) }, { text: false }]) {
    await assert.rejects(synthesize(provider, input), { code: 'LOCAL_SPEECH_INVALID_REQUEST' });
  }
  assert.equal(calls, 0);
  assert.deepEqual(await synthesize(provider, { text: '\u{1f642}'.repeat(500) }), output);
  assert.equal(calls, 1);
});

test('rejects malformed transcript JSON and invalid WAV responses', async () => {
  for (const response of [new Response('{"text":"private"}'), Response.json({ text: 'private', extra: true }),
    Response.json({ text: null }), Response.json({ text: '\ud800' }),
    new Response(Buffer.from([0xff]), { headers: { 'Content-Type': 'application/json' } }),
    new Response('{"text":"private"}', { headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' } })]) {
    const provider = createLocalSpeechProvider({ fetchImpl: async () => response });
    await assert.rejects(transcribe(provider), { code: 'LOCAL_SPEECH_UPSTREAM_FAILED' });
  }
  for (const wav of [Buffer.from('RIFF fake WAVE'), makeWav({ rate: 96_000 }),
    makeWav({ rate: 8_000, pcm: Buffer.alloc(30 * 8_000 * 2 + 2) }), makeWav().subarray(0, 50)]) {
    const provider = createLocalSpeechProvider({ fetchImpl: async () => new Response(wav, { headers: { 'Content-Type': 'audio/wav' } }) });
    await assert.rejects(synthesize(provider), { code: 'LOCAL_SPEECH_UPSTREAM_FAILED' });
  }
});

test('both response byte caps hold before and during a body read', async () => {
  for (const [invoke, type, limit] of [[transcribe, 'application/json', 64 * 1024], [synthesize, 'audio/wav', 2_880_044]]) {
    for (const declared of [true, false]) {
      let pulls = 0;
      let cancelled = false;
      const body = new ReadableStream({
        pull(controller) { pulls += 1; controller.enqueue(Buffer.alloc(Math.floor(limit / 2) + 1)); },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 });
      const headers = { 'Content-Type': type, ...(declared ? { 'Content-Length': String(limit + 1) } : {}) };
      const provider = createLocalSpeechProvider({ fetchImpl: async () => new Response(body, { headers }) });
      await assert.rejects(invoke(provider), { code: 'LOCAL_SPEECH_UPSTREAM_FAILED' });
      assert.equal(pulls, declared ? 0 : 2);
      assert.equal(cancelled, true);
      assert.equal(body.locked, false);
    }
  }
});

test('pre-abort does not fetch; a deadline aborts hung transport and discards a late response', async () => {
  const late = Promise.withResolvers();
  let fetchSignal;
  let cancelled = false;
  const provider = createLocalSpeechProvider({ timeoutMs: 20, fetchImpl: (_url, { signal }) => {
    fetchSignal = signal;
    return late.promise;
  } });
  await assert.rejects(transcribe(provider, { signal: AbortSignal.abort(new Error('private')) }), { code: 'LOCAL_SPEECH_CANCELLED' });
  assert.equal(fetchSignal, undefined);
  await assert.rejects(transcribe(provider), { code: 'LOCAL_SPEECH_TIMEOUT' });
  assert.equal(fetchSignal.aborted, true);
  late.resolve(new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'Content-Type': 'application/json' } }));
  await setImmediate();
  assert.equal(cancelled, true);
});

test('caller abort and timeout cancel a stalled body without exposing the abort reason', async () => {
  for (const fromCaller of [true, false]) {
    const caller = new AbortController();
    const reading = Promise.withResolvers();
    let cancelled = false;
    const body = new ReadableStream({ pull: reading.resolve, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    const provider = createLocalSpeechProvider({ timeoutMs: fromCaller ? 1_000 : 20,
      fetchImpl: async () => new Response(body, { headers: { 'Content-Type': 'audio/wav' } }),
    });
    const pending = assert.rejects(synthesize(provider, { signal: caller.signal }), (error) => {
      assert.equal(error.code, fromCaller ? 'LOCAL_SPEECH_CANCELLED' : 'LOCAL_SPEECH_TIMEOUT');
      assert.doesNotMatch(String(error), /private/u);
      assert.equal(error.cause, undefined);
      return true;
    });
    await reading.promise;
    if (fromCaller) caller.abort(new Error('private caller reason'));
    await pending;
    await setImmediate();
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
  }
});

test('a stalled real loopback response is disconnected at the adapter deadline', { timeout: 5000 }, async (t) => {
  const closed = Promise.withResolvers();
  const baseUrl = await fixture(t, (_request, response) => {
    response.once('close', closed.resolve);
    response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '28' });
    response.write('{"text":"synthetic');
  });
  await assert.rejects(transcribe(createLocalSpeechProvider({ baseUrl, timeoutMs: 500 })), { code: 'LOCAL_SPEECH_TIMEOUT' });
  await closed.promise;
});

const smokeUrl = process.env.MEDICALL_LOCAL_SPEECH_SMOKE_URL;
test('configured Python engines: synthesize and transcribe a synthetic utterance over loopback', { skip: !smokeUrl }, async () => {
  const provider = createLocalSpeechProvider({ baseUrl: smokeUrl, timeoutMs: 30_000 });
  const wav = await synthesize(provider, { text: 'Hello world. This is a local speech test.' });
  const hindi = await synthesize(provider, { language: 'hi', text: '\u0928\u092e\u0938\u094d\u0924\u0947' });
  assert.ok(hindi.subarray(44).some((value) => value !== 0));
  const rate = wav.readUInt32LE(24);
  const samples = (wav.length - 44) / 2;
  const pcm = Buffer.alloc(Math.floor(samples * 16_000 / rate) * 2);
  for (let offset = 0; offset < pcm.length; offset += 2) {
    const source = Math.floor(offset / 2 * rate / 16_000);
    pcm.writeInt16LE(wav.readInt16LE(44 + source * 2), offset);
  }
  const { text } = await transcribe(provider, { audio: makeWav({ pcm }) });
  assert.match(text, /hello world/i);
  assert.match(text, /speech test/i);
});
