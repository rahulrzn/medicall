import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STT_MAX_AUDIO_BYTES, SttError } from '../server/voice/stt.mjs';
import { createWisprProvider } from '../server/voice/wispr.mjs';

const apiKey = 'mock-not-a-credential';
const request = (options = {}) => ({ audio: wav(), mimeType: 'audio/wav', ...options });
const response = () => Response.json({
  id: '00000000-0000-0000-0000-000000000001', text: '  Clinic hours?  ',
  detected_language: 'en', total_time: 100, generated_tokens: 3,
});

function wav(dataBytes = 4) {
  const audio = Buffer.alloc(44 + dataBytes);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(16_000, 24);
  audio.writeUInt32LE(32_000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(dataBytes, 40);
  return audio;
}

function changed(write) {
  const audio = wav();
  write(audio);
  return audio;
}

test('uses the fixed official REST wire contract and exposes only trimmed draft text', async () => {
  const sent = [];
  const provider = createWisprProvider({
    apiKey, endpoint: 'https://alternate.invalid/',
    fetchImpl: async (url, { signal, ...options }) => {
      assert.ok(signal instanceof AbortSignal);
      assert.equal(signal.aborted, false);
      sent.push({ url, ...options, body: JSON.parse(options.body) });
      return response();
    },
  });
  const bytes = changed((audio) => audio.writeInt16LE(-128, 44));
  const wrapped = new Uint8Array(bytes.length + 4);
  wrapped.set(bytes, 2);
  const audio = wrapped.subarray(2, -2);
  assert.equal(provider.configured, true);
  assert.deepEqual(await provider.transcribe(request({
    audio, context: { user_identifier: 'never-send' }, endpoint: 'https://alternate.invalid/',
  })), { text: 'Clinic hours?' });
  assert.deepEqual(sent, [{
    url: 'https://platform-api.wisprflow.ai/api/v1/dash/api', method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: { audio: bytes.toString('base64'), language: ['en'], context: {} },
  }]);
});

test('fails closed without a nonblank, header-safe key and rejects invalid config', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return response(); };
  for (const key of [undefined, '', ' ', 'mock\r\nInjected: yes', 'mock\n', 1]) {
    const provider = createWisprProvider({ apiKey: key, fetchImpl });
    assert.equal(provider.configured, false);
    await assert.rejects(provider.transcribe(request()), { name: 'SttError', code: 'STT_NOT_CONFIGURED' });
  }
  for (const timeoutMs of [0, Infinity, 1.5, 30_001]) {
    assert.throws(() => createWisprProvider({ apiKey, fetchImpl, timeoutMs }), { code: 'STT_INVALID_CONFIG' });
  }
  assert.throws(() => createWisprProvider({ apiKey, fetchImpl: null }), { code: 'STT_INVALID_CONFIG' });
  assert.equal(calls, 0);
});

test('checks exact MIME, language, and signal without attempting a request', async () => {
  let calls = 0;
  const provider = createWisprProvider({ apiKey, fetchImpl: async () => { calls += 1; return response(); } });
  for (const mimeType of [undefined, 'audio/x-wav', 'audio/wav; codecs=pcm', 'audio/webm', 'audio/mp4', 'Audio/Wav']) {
    await assert.rejects(provider.transcribe(request({ mimeType })), { code: 'STT_INVALID_AUDIO' });
  }
  for (const language of ['ta', 'en-IN', 'auto', 'EN', [], ['en'], null]) {
    await assert.rejects(provider.transcribe(request({ language })), { code: 'STT_INVALID_REQUEST' });
  }
  await assert.rejects(provider.transcribe(null), { code: 'STT_INVALID_REQUEST' });
  await assert.rejects(provider.transcribe(request({ signal: {} })), { code: 'STT_INVALID_REQUEST' });
  assert.equal(calls, 0);
});

test('rejects malformed or oversized WAVs and accepts the exact 15-second limit', async () => {
  let calls = 0;
  const provider = createWisprProvider({ apiKey, fetchImpl: async () => { calls += 1; return response(); } });
  for (const audio of [
    'UklGRg==', new ArrayBuffer(48), Buffer.alloc(0), Buffer.alloc(48), wav().subarray(0, 40),
    changed((audio) => audio.write('RIFX', 0)), changed((audio) => audio.write('WEBM', 8)),
    changed((audio) => audio.writeUInt32LE(37, 4)), changed((audio) => audio.write('JUNK', 12)),
    changed((audio) => audio.writeUInt32LE(18, 16)), changed((audio) => audio.writeUInt16LE(3, 20)),
    changed((audio) => audio.writeUInt16LE(2, 22)), changed((audio) => audio.writeUInt32LE(48_000, 24)),
    changed((audio) => audio.writeUInt32LE(16_000, 28)), changed((audio) => audio.writeUInt16LE(1, 32)),
    changed((audio) => audio.writeUInt16LE(8, 34)), changed((audio) => audio.write('LIST', 36)),
    changed((audio) => audio.writeUInt32LE(2, 40)), wav(0), wav(3), wav(480_002),
  ]) {
    await assert.rejects(provider.transcribe(request({ audio })), { code: 'STT_INVALID_AUDIO' });
  }
  assert.equal(calls, 0);
  assert.equal(STT_MAX_AUDIO_BYTES, 480_044);
  assert.deepEqual(await provider.transcribe(request({ audio: wav(480_000), language: 'en' })), { text: 'Clinic hours?' });
  assert.equal(calls, 1);
});

test('returns generic errors for status, redirect, network, malformed JSON and invalid text', async (context) => {
  const upstreamError = new Error(`private detail: ${apiKey}`);
  const examples = {
    unauthorized: () => Response.json({ detail: upstreamError.message }, { status: 401 }),
    redirect: () => Response.redirect('https://alternate.invalid/transcribe'),
    redirected: () => Object.defineProperty(response(), 'redirected', { value: true }),
    network: () => { throw upstreamError; },
    partial: () => Response.json({ text: 'valid shape' }, { status: 206 }),
    wrongContentType: () => new Response('{"text":"valid shape"}'),
    noBody: () => new Response(null, { headers: { 'Content-Type': 'application/json' } }),
    malformed: () => new Response('{', { headers: { 'Content-Type': 'application/json' } }),
    invalidUtf8: () => new Response(new Uint8Array([0xc3, 0x28]), { headers: { 'Content-Type': 'application/json' } }),
    nullJson: () => Response.json(null),
    array: () => Response.json([{ text: 'valid shape inside array' }]),
    missing: () => Response.json({ id: 'private' }),
    wrongType: () => Response.json({ text: 7 }),
    blank: () => Response.json({ text: '  \n\t' }),
    control: () => Response.json({ text: 'foo\u0000bar' }),
    surrogate: () => Response.json({ text: 'foo\ud800bar' }),
    tooLong: () => Response.json({ text: 'x'.repeat(4_097) }),
  };
  for (const [name, makeResponse] of Object.entries(examples)) {
    await context.test(name, async () => {
      let calls = 0;
      const provider = createWisprProvider({ apiKey, fetchImpl: async () => { calls += 1; return makeResponse(); } });
      await assert.rejects(provider.transcribe(request()), (error) => {
        assert.ok(error instanceof SttError);
        assert.equal(error.code, 'STT_UPSTREAM_FAILED');
        assert.equal(error.message, 'Speech transcription failed.');
        assert.equal(error.cause, undefined);
        assert.ok(!String(error.stack).includes(upstreamError.message));
        return true;
      });
      assert.equal(calls, 1);
    });
  }
});

test('caps response bytes even with a misleading length and cancels rejected bodies', async () => {
  for (const [length, oversizedHeaders] of [[undefined, false], ['4', false], ['65537', true]]) {
    let cancelled = false;
    let pulls = 0;
    const headers = { 'Content-Type': 'application/json' };
    if (length !== undefined) headers['Content-Length'] = length;
    const body = new ReadableStream({
      pull(stream) {
        pulls += 1;
        stream.enqueue(new Uint8Array(32_768).fill(32));
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const provider = createWisprProvider({ apiKey, fetchImpl: async () => new Response(body, { headers }) });
    await assert.rejects(provider.transcribe(request()), { code: 'STT_UPSTREAM_FAILED' });
    assert.equal(cancelled, true);
    assert.equal(pulls, oversizedHeaders ? 0 : 3);
  }
});

test('deadline aborts even a non-cooperating fetch and cancels a late response unread', async () => {
  let fetchSignal;
  let finishFetch;
  let cancelled = false;
  const provider = createWisprProvider({
    apiKey, timeoutMs: 20,
    fetchImpl: async (_url, { signal }) => {
      fetchSignal = signal;
      return new Promise((resolve) => { finishFetch = resolve; });
    },
  });
  await assert.rejects(provider.transcribe(request()), { code: 'STT_TIMEOUT' });
  assert.equal(fetchSignal.aborted, true);
  finishFetch(new Response(new ReadableStream({ cancel() { cancelled = true; } }), {
    headers: { 'Content-Type': 'application/json' },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, true);
});

test('pre-aborted caller prevents a request; an in-flight abort stays generic', async () => {
  const caller = new AbortController();
  let calls = 0;
  let fetchSignal;
  const provider = createWisprProvider({
    apiKey,
    fetchImpl: async (_url, { signal }) => {
      calls += 1;
      fetchSignal = signal;
      return new Promise(() => {});
    },
  });
  const aborted = AbortSignal.abort(new Error('private cancellation reason'));
  await assert.rejects(provider.transcribe(request({ signal: aborted })), { code: 'STT_CANCELLED' });
  assert.equal(calls, 0);
  const pending = provider.transcribe(request({ signal: caller.signal }));
  caller.abort(new Error('private cancellation reason'));
  await assert.rejects(pending, { code: 'STT_CANCELLED', message: 'Speech transcription was cancelled.' });
  assert.equal(calls, 1);
  assert.equal(fetchSignal.aborted, true);
});

test('timeout and caller abort both cancel a stalled response body', async () => {
  for (const cancelFromCaller of [false, true]) {
    const caller = new AbortController();
    let cancelled = false;
    let started;
    const reading = new Promise((resolve) => { started = resolve; });
    const body = new ReadableStream({
      pull() { started(); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const provider = createWisprProvider({
      apiKey, timeoutMs: cancelFromCaller ? 1_000 : 20,
      fetchImpl: async () => new Response(body, { headers: { 'Content-Type': 'application/json' } }),
    });
    const pending = provider.transcribe(request({ signal: caller.signal }));
    const check = assert.rejects(pending, { code: cancelFromCaller ? 'STT_CANCELLED' : 'STT_TIMEOUT' });
    await reading;
    if (cancelFromCaller) caller.abort();
    await check;
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
  }
});
