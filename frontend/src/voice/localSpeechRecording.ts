import workletUrl from './localSpeechWorklet.js?url&no-inline';

const OUTPUT_RATE = 16000;
const MAX_SECONDS = 12;
const MAX_SAMPLES = OUTPUT_RATE * MAX_SECONDS;
const SETUP_TIMEOUT_MS = 10000;
const FINISH_TIMEOUT_MS = 500;
const SILENCE_PEAK = 66;

type RecordingOptions = { signal: AbortSignal; onRecording: () => void };
type Recording = { audio: Promise<Blob>; finish: () => void };
type Phase = 'starting' | 'recording' | 'finishing' | 'done';

const failure = () => new Error('Microphone recording failed.');
const noInput = () => new Error('No microphone input was available.');
const noFrames = () => new Error('No microphone audio was received.');

function permissionFailure(error: unknown): Error {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return new Error('Microphone permission was not granted.');
    }
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') return noInput();
  }
  return failure();
}

function encodeWav(samples: Int16Array): Blob {
  const pcmBytes = samples.length * Int16Array.BYTES_PER_ELEMENT;
  const wav = new DataView(new ArrayBuffer(44 + pcmBytes));
  wav.setUint32(0, 0x52494646);
  wav.setUint32(4, 36 + pcmBytes, true);
  wav.setUint32(8, 0x57415645);
  wav.setUint32(12, 0x666d7420);
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true);
  wav.setUint16(22, 1, true);
  wav.setUint32(24, OUTPUT_RATE, true);
  wav.setUint32(28, OUTPUT_RATE * 2, true);
  wav.setUint16(32, 2, true);
  wav.setUint16(34, 16, true);
  wav.setUint32(36, 0x64617461);
  wav.setUint32(40, pcmBytes, true);
  for (let index = 0; index < samples.length; index += 1) wav.setInt16(44 + index * 2, samples[index], true);
  return new Blob([wav.buffer], { type: 'audio/wav' });
}

export function canRecordLocalSpeech(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext === true
    && typeof window.navigator.mediaDevices?.getUserMedia === 'function'
    && typeof window.AudioContext === 'function' && 'audioWorklet' in window.AudioContext.prototype
    && typeof window.AudioWorkletNode === 'function';
}

export function startLocalSpeechRecording({ signal, onRecording }: RecordingOptions): Recording {
  let phase: Phase = 'starting';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let worklet: AudioWorkletNode | undefined;
  let resolveAudio: (value: Blob) => void;
  let rejectAudio: (error: Error) => void;
  const audio = new Promise<Blob>((resolve, reject) => {
    resolveAudio = resolve;
    rejectAudio = reject;
  });

  function releaseInput() {
    source?.disconnect();
    source = undefined;
    for (const track of stream?.getTracks() ?? []) {
      track.removeEventListener('ended', onTrackEnded);
      track.stop();
    }
    stream = undefined;
  }

  function settle(result: Blob | Error) {
    if (phase === 'done') return;
    phase = 'done';
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    releaseInput();
    if (worklet) {
      worklet.removeEventListener('processorerror', onFailure);
      worklet.port.onmessage = null;
      worklet.port.close();
      worklet.disconnect();
      worklet = undefined;
    }
    if (context) {
      context.removeEventListener('statechange', onContextStateChange);
      if (context.state !== 'closed') void context.close().catch(() => {});
      context = undefined;
    }
    if (result instanceof Blob) resolveAudio(result);
    else rejectAudio(result);
  }

  function onAbort() { settle(new DOMException('Recording was cancelled.', 'AbortError')); }
  function onFailure() { settle(failure()); }
  function onTrackEnded() { settle(noInput()); }

  function onContextStateChange() {
    if (context?.state === 'closed' || (phase === 'recording' && context?.state !== 'running')) onFailure();
  }

  function finish() {
    if (phase === 'starting') {
      settle(noFrames());
    } else if (phase === 'recording' && worklet) {
      phase = 'finishing';
      clearTimeout(timer);
      releaseInput();
      timer = setTimeout(onFailure, FINISH_TIMEOUT_MS);
      try {
        worklet.port.postMessage('finish');
      } catch {
        onFailure();
      }
    }
  }

  function onWorkletMessage({ data }: MessageEvent<unknown>) {
    if (data === 'recording' && phase === 'starting') {
      phase = 'recording';
      clearTimeout(timer);
      timer = setTimeout(finish, MAX_SECONDS * 1000);
      try {
        onRecording();
      } catch {
        onFailure();
      }
      return;
    }
    if (phase !== 'recording' && phase !== 'finishing') return;

    if (!(data instanceof Int16Array) || data.length > MAX_SAMPLES) {
      onFailure();
    } else if (!data.length) {
      settle(noFrames());
    } else if (!data.some((sample) => Math.abs(sample) >= SILENCE_PEAK)) {
      settle(new Error('No audible microphone input was recorded.'));
    } else {
      releaseInput();
      try {
        settle(encodeWav(data));
      } catch {
        onFailure();
      }
    }
  }

  async function setup() {
    const audioContext = new window.AudioContext();
    context = audioContext;
    audioContext.addEventListener('statechange', onContextStateChange);
    const permission = window.navigator.mediaDevices.getUserMedia({ audio: true }).then((grantedStream) => {
      if (phase === 'done') {
        for (const track of grantedStream.getTracks()) track.stop();
        return;
      }
      stream = grantedStream;
      const tracks = grantedStream.getAudioTracks();
      if (!tracks.length || tracks.some((track) => track.readyState === 'ended')) {
        onTrackEnded();
        return;
      }
      for (const track of tracks) track.addEventListener('ended', onTrackEnded);
    }, (error: unknown) => settle(permissionFailure(error)));

    await Promise.all([permission, audioContext.resume(), audioContext.audioWorklet.addModule(workletUrl)]);
    if (phase !== 'starting' || !stream) return;

    source = audioContext.createMediaStreamSource(stream);
    worklet = new window.AudioWorkletNode(audioContext, 'local-speech-recorder', {
      channelCount: 1,
      channelCountMode: 'explicit',
      outputChannelCount: [1],
      processorOptions: { outputRate: OUTPUT_RATE, maxSamples: MAX_SAMPLES },
    });
    worklet.port.onmessage = onWorkletMessage;
    worklet.addEventListener('processorerror', onFailure);
    source.connect(worklet);
    worklet.connect(audioContext.destination);
  }

  if (signal.aborted) {
    onAbort();
  } else if (!canRecordLocalSpeech()) {
    settle(new Error('Microphone recording is unavailable in this browser.'));
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => settle(source ? noFrames() : new Error('Microphone setup timed out.')), SETUP_TIMEOUT_MS);
    void setup().catch(onFailure);
  }
  return { audio, finish };
}
