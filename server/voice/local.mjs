import { Buffer } from 'node:buffer';
import { addAbortListener } from 'node:events';
import { request as httpRequest } from 'node:http';
import { Readable } from 'node:stream';

const defaultBaseUrl = 'http://127.0.0.1:8765';
const loopbackOrigin = /^http:\/\/127\.0\.0\.1(?::([1-9][0-9]{0,4}))?$/u;
const defaultTimeoutMs = 10_000;
const maxTimeoutMs = 30_000;
const audioType = 'audio/wav';
const jsonType = 'application/json';
const sampleBytes = 2;
const maxAudioSeconds = 30;
const maxAudioBytes = 1_000_000;
const maxSynthesisRequestBytes = 4096;
const maxSynthesisTextLength = 500;
const maxSynthesisRate = 48_000;
const maxSynthesisResponseBytes = 44 + maxAudioSeconds * maxSynthesisRate * sampleBytes;
const maxTranscriptBytes = 64 * 1024;
export const speechLanguages = Object.freeze(['en', 'ta', 'hi']);
const unsupportedTextControls = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u;

const errors = {
  LOCAL_SPEECH_INVALID_CONFIG: 'Invalid local speech provider configuration.',
  LOCAL_SPEECH_INVALID_REQUEST: 'Invalid local speech request.',
  LOCAL_SPEECH_INVALID_AUDIO: 'Unsupported local speech audio.',
  LOCAL_SPEECH_CANCELLED: 'Local speech request was cancelled.',
  LOCAL_SPEECH_TIMEOUT: 'Local speech request timed out.',
  LOCAL_SPEECH_UPSTREAM_FAILED: 'Local speech request failed.',
};

class LocalSpeechError extends Error {
  constructor(code) {
    super(errors[code]);
    this.name = 'LocalSpeechError';
    this.code = code;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validSignal(signal) {
  return signal === undefined || signal instanceof AbortSignal;
}

function isPcmWave(wav, expectedRate) {
  if (wav.length < 44 || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE'
    || wav.readUInt32LE(4) !== wav.length - 8) return false;

  let offset = 12;
  let rate = 0;
  let dataBytes = 0;
  while (offset + 8 <= wav.length) {
    const chunk = wav.toString('latin1', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    offset = end + size % 2;
    if (offset > wav.length) return false;
    if (chunk === 'fmt ') {
      if (rate || (size !== 16 && size !== 18) || (size === 18 && wav.readUInt16LE(end - 2) !== 0)) return false;
      rate = wav.readUInt32LE(start + 4);
      if ((expectedRate === undefined ? rate < 8000 || rate > maxSynthesisRate : rate !== expectedRate)
        || wav.readUInt16LE(start) !== 1 || wav.readUInt16LE(start + 2) !== 1 || wav.readUInt32LE(start + 8) !== rate * sampleBytes
        || wav.readUInt16LE(start + 12) !== sampleBytes || wav.readUInt16LE(start + 14) !== 16) return false;
    } else if (chunk === 'data') {
      if (!rate || dataBytes || !size || size % sampleBytes || size > maxAudioSeconds * rate * sampleBytes) return false;
      dataBytes = size;
    }
  }
  return offset === wav.length && dataBytes !== 0;
}

export function directLoopbackFetch(url, { method, headers, body, signal }) {
  const target = new URL(url);
  if (target.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(target.hostname)) throw new Error('Local HTTP only.');
  return new Promise((resolve, reject) => {
    const request = httpRequest(target, { method, headers, signal, agent: false }, (incoming) => {
      resolve({
        ok: incoming.statusCode >= 200 && incoming.statusCode < 300,
        status: incoming.statusCode,
        headers: { get: (name) => incoming.headersDistinct[name]?.join(', ') ?? null },
        body: Readable.toWeb(incoming, { strategy: { highWaterMark: 0 } }),
      });
    });
    request.on('error', reject);
    request.end(body);
  });
}

async function readResponse(response, type, limit, signal) {
  const { body, headers } = response;
  const declared = headers.get('content-length');
  const length = declared === null ? null : Number(declared);
  if (signal.aborted || response.status !== 200 || response.redirected || !body
    || headers.get('content-encoding') !== null
    || headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== type
    || (declared !== null && (!/^[0-9]+$/u.test(declared) || length < 1 || length > limit))) {
    void body?.cancel().catch(() => {});
    throw new Error();
  }

  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const listener = addAbortListener(signal, cancel);
  const result = Buffer.alloc(length ?? limit);
  let bytes = 0;
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (!(value instanceof Uint8Array) || !value.byteLength || bytes + value.byteLength > result.length) throw new Error();
      result.set(value, bytes);
      bytes += value.byteLength;
    }
    complete = true;
    if (!bytes || (length !== null && bytes !== length)) throw new Error();
    return bytes === result.length ? result : Buffer.from(result.subarray(0, bytes));
  } finally {
    listener[Symbol.dispose]();
    if (!complete) cancel();
    reader.releaseLock();
  }
}

export function createLocalSpeechProvider(options = {}) {
  if (!isRecord(options)) throw new LocalSpeechError('LOCAL_SPEECH_INVALID_CONFIG');
  const { baseUrl = defaultBaseUrl, fetchImpl = directLoopbackFetch, timeoutMs = defaultTimeoutMs } = options;
  const origin = typeof baseUrl === 'string' && loopbackOrigin.exec(baseUrl);
  if (!origin || origin[0] !== baseUrl || Number(origin[1] ?? 80) > 65535 || typeof fetchImpl !== 'function'
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs) {
    throw new LocalSpeechError('LOCAL_SPEECH_INVALID_CONFIG');
  }
  const host = `127.0.0.1:${origin[1] ?? 80}`;

  async function post(path, body, signal) {
    if (signal?.aborted) throw new LocalSpeechError('LOCAL_SPEECH_CANCELLED');
    const stt = path === transcribePath;
    const controller = new AbortController();
    let timer;
    let listener;
    const interrupted = new Promise((_resolve, reject) => {
      const interrupt = (code) => {
        reject(new LocalSpeechError(code));
        controller.abort();
      };
      timer = setTimeout(() => interrupt('LOCAL_SPEECH_TIMEOUT'), timeoutMs);
      if (signal) listener = addAbortListener(signal, () => interrupt('LOCAL_SPEECH_CANCELLED'));
    });
    const operation = async () => {
      try {
        const type = stt ? jsonType : audioType;
        const response = await fetchImpl(`${baseUrl}${path}`, {
          method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'omit', signal: controller.signal, body,
          headers: { Host: host, 'Content-Type': stt ? audioType : jsonType, 'Content-Length': String(body.length),
            Accept: type, 'Accept-Encoding': 'identity' },
        });
        const result = await readResponse(response, type, stt ? maxTranscriptBytes : maxSynthesisResponseBytes, controller.signal);
        if (stt) {
          const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result));
          if (!isRecord(data) || Object.keys(data).length !== 1 || typeof data.text !== 'string' || !data.text.isWellFormed()) throw new Error();
          return { text: data.text };
        }
        if (!isPcmWave(result)) throw new Error();
        return result;
      } catch {
        throw new LocalSpeechError('LOCAL_SPEECH_UPSTREAM_FAILED');
      }
    };
    try {
      return await Promise.race([interrupted, operation()]);
    } finally {
      clearTimeout(timer);
      listener?.[Symbol.dispose]();
      controller.abort();
    }
  }

  return Object.freeze({
    async transcribe(input) {
      if (!isRecord(input)) throw new LocalSpeechError('LOCAL_SPEECH_INVALID_REQUEST');
      const { audio, language, signal } = input;
      if ((language !== 'auto' && !speechLanguages.includes(language)) || !validSignal(signal)) throw new LocalSpeechError('LOCAL_SPEECH_INVALID_REQUEST');
      if (!(audio instanceof Uint8Array) || audio.byteLength > maxAudioBytes) throw new LocalSpeechError('LOCAL_SPEECH_INVALID_AUDIO');
      const wav = Buffer.from(audio);
      if (!isPcmWave(wav, 16_000)) throw new LocalSpeechError('LOCAL_SPEECH_INVALID_AUDIO');
      return post(`/transcribe?language=${language}`, wav, signal);
    },
    async synthesize(input) {
      if (!isRecord(input)) throw new LocalSpeechError('LOCAL_SPEECH_INVALID_REQUEST');
      const { text, language, signal } = input;
      if (!speechLanguages.includes(language) || !validSignal(signal) || typeof text !== 'string'
        || text.length > 2 * maxSynthesisTextLength || [...text].length > maxSynthesisTextLength || /^\p{White_Space}*$/u.test(text)
        || !text.isWellFormed() || unsupportedTextControls.test(text)) throw new LocalSpeechError('LOCAL_SPEECH_INVALID_REQUEST');
      const body = Buffer.from(JSON.stringify({ text, language }));
      if (body.length > maxSynthesisRequestBytes) throw new LocalSpeechError('LOCAL_SPEECH_INVALID_REQUEST');
      return post('/synthesize', body, signal);
    },
  });
}
