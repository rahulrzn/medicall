import { addAbortListener } from 'node:events';
import { createSttProvider, SttError } from './stt.mjs';

const endpoint = 'https://platform-api.wisprflow.ai/api/v1/dash/api';
const maxResponseBytes = 64 * 1024;

async function readTranscript(response, signal) {
  const { body, headers } = response;
  if (signal.aborted || response.status !== 200 || response.redirected || !body
    || headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json'
    || Number(headers.get('content-length')) > maxResponseBytes) {
    void body?.cancel().catch(() => {});
    throw new Error();
  }

  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const abortListener = addAbortListener(signal, cancel);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let json = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (!value.byteLength || bytes > maxResponseBytes) throw new Error();
      json += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    abortListener[Symbol.dispose]();
    reader.releaseLock();
  }
  const payload = JSON.parse(json + decoder.decode());
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Object.hasOwn(payload, 'text')) throw new Error();
  return payload.text;
}

export function createWisprProvider({ apiKey, fetchImpl = globalThis.fetch, timeoutMs } = {}) {
  if (typeof fetchImpl !== 'function') throw new SttError('STT_INVALID_CONFIG');
  const configured = typeof apiKey === 'string' && apiKey.length > 0 && !/[^\x21-\x7E]/u.test(apiKey);
  return createSttProvider({
    configured, timeoutMs,
    async request({ audio, language, signal }) {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ audio: audio.toString('base64'), language: [language], context: {} }),
        signal,
      });
      return readTranscript(response, signal);
    },
  });
}
