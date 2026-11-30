import { Buffer } from 'node:buffer';
import { addAbortListener } from 'node:events';

export const STT_MIME_TYPE = 'audio/wav';
const wavHeaderBytes = 44;
const sampleRate = 16_000;
const sampleBytes = 2;
export const STT_MAX_AUDIO_BYTES = wavHeaderBytes + 15 * sampleRate * sampleBytes;

const defaultTimeoutMs = 10_000;
const maxTimeoutMs = 30_000;
const maxTranscriptLength = 4_096;
const transcriptControls = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u;
const errors = {
  STT_INVALID_CONFIG: 'Invalid speech provider configuration.',
  STT_NOT_CONFIGURED: 'Speech transcription is not configured.',
  STT_INVALID_REQUEST: 'Invalid speech transcription request.',
  STT_INVALID_AUDIO: 'Unsupported speech audio.',
  STT_CANCELLED: 'Speech transcription was cancelled.',
  STT_TIMEOUT: 'Speech transcription timed out.',
  STT_UPSTREAM_FAILED: 'Speech transcription failed.',
};

export class SttError extends Error {
  constructor(code) {
    super(errors[code]);
    this.name = 'SttError';
    this.code = code;
  }
}

function checkedWav(audio, mimeType) {
  const length = audio instanceof Uint8Array ? audio.byteLength : 0;
  if (mimeType !== STT_MIME_TYPE || length <= wavHeaderBytes || length > STT_MAX_AUDIO_BYTES || length % sampleBytes) {
    throw new SttError('STT_INVALID_AUDIO');
  }
  const wav = Buffer.from(audio.subarray(0, length));
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.readUInt32LE(4) !== length - 8
    || wav.toString('latin1', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16
    || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== sampleRate
    || wav.readUInt32LE(28) !== sampleRate * sampleBytes || wav.readUInt16LE(32) !== sampleBytes
    || wav.readUInt16LE(34) !== 16 || wav.toString('latin1', 36, 40) !== 'data'
    || wav.readUInt32LE(40) !== length - wavHeaderBytes) {
    throw new SttError('STT_INVALID_AUDIO');
  }
  return wav;
}

export function createSttProvider({ configured, request, timeoutMs = defaultTimeoutMs }) {
  if (typeof configured !== 'boolean' || typeof request !== 'function'
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs) {
    throw new SttError('STT_INVALID_CONFIG');
  }

  return Object.freeze({
    configured,
    async transcribe(input) {
      if (!configured) throw new SttError('STT_NOT_CONFIGURED');
      if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new SttError('STT_INVALID_REQUEST');
      const { audio, mimeType, language = 'en', signal } = input;
      if (language !== 'en' || (signal !== undefined && !(signal instanceof AbortSignal))) {
        throw new SttError('STT_INVALID_REQUEST');
      }
      if (signal?.aborted) throw new SttError('STT_CANCELLED');
      const wav = checkedWav(audio, mimeType);

      const controller = new AbortController();
      let timer;
      let abortListener;
      const interrupted = new Promise((_resolve, reject) => {
        const interrupt = (code) => {
          reject(new SttError(code));
          controller.abort();
        };
        timer = setTimeout(() => interrupt('STT_TIMEOUT'), timeoutMs);
        if (signal) abortListener = addAbortListener(signal, () => interrupt('STT_CANCELLED'));
      });
      const operation = async () => {
        try {
          const text = await request({ audio: wav, language, signal: controller.signal });
          controller.signal.throwIfAborted();
          if (typeof text !== 'string' || text.length > maxTranscriptLength || !text.isWellFormed()
            || transcriptControls.test(text) || !text.trim()) throw new Error();
          return { text: text.trim() };
        } catch {
          throw new SttError('STT_UPSTREAM_FAILED');
        }
      };
      try {
        return await Promise.race([interrupted, operation()]);
      } finally {
        clearTimeout(timer);
        abortListener?.[Symbol.dispose]();
        controller.abort();
      }
    },
  });
}
