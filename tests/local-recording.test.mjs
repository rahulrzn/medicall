import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const workletAsset = '/assets/localSpeechWorklet-test.js';
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './localSpeechWorklet.js?url&no-inline') {
      return { shortCircuit: true, url: `data:text/javascript,export default '${workletAsset}'` };
    }
    return nextResolve(specifier, context);
  },
});
const { canRecordLocalSpeech, startLocalSpeechRecording } = await import('../frontend/src/voice/localSpeechRecording.ts');
hooks.deregister();

const workletSource = readFileSync(new URL('../frontend/src/voice/localSpeechWorklet.js', import.meta.url), 'utf8');
const flush = () => new Promise(setImmediate);

function browser(testContext, { inputRate = 48000, secure = true, withWorklet = true, ...options } = {}) {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const track = new EventTarget();
  track.readyState = 'live';
  track.stop = testContext.mock.fn(() => { track.readyState = 'ended'; });
  const tracks = options.tracks ?? [track];
  const stream = { getAudioTracks: () => tracks, getTracks: () => tracks };
  const getUserMedia = testContext.mock.fn(() => options.permission ?? Promise.resolve(stream));
  const destination = {};
  const source = { connect: testContext.mock.fn(), disconnect: testContext.mock.fn() };
  const close = testContext.mock.fn(async () => {});
  const addModule = testContext.mock.fn(() => options.moduleReady ?? Promise.resolve());
  let processor;
  let node;

  class AudioContext extends EventTarget {
    state = 'suspended';
    destination = destination;
    close = close;

    get audioWorklet() { return { addModule }; }

    async resume() { this.state = 'running'; }

    createMediaStreamSource() { return source; }
  }

  class AudioWorkletNode extends EventTarget {
    connect = testContext.mock.fn();
    disconnect = testContext.mock.fn();

    constructor(_context, name, nodeOptions) {
      super();
      node = this;
      node.options = nodeOptions;
      let processorPort;
      this.port = {
        close: testContext.mock.fn(),
        postMessage: (data) => {
          if (options.stallFinish) return;
          queueMicrotask(() => processorPort.onmessage?.({ data }));
        },
      };
      class AudioWorkletProcessor {
        port = processorPort = {
          postMessage: (data, transfer = []) => {
            const message = structuredClone(data, { transfer });
            queueMicrotask(() => node.port.onmessage?.({ data: message }));
          },
        };
      }
      runInNewContext(workletSource, {
        AudioWorkletProcessor,
        sampleRate: inputRate,
        registerProcessor(registered, Processor) {
          assert.equal(registered, name);
          processor = new Processor(nodeOptions);
        },
      });
    }
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      isSecureContext: secure, navigator: { mediaDevices: { getUserMedia } },
      AudioContext, AudioWorkletNode: withWorklet ? AudioWorkletNode : undefined,
    },
  });
  testContext.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  });
  return {
    track, stream, getUserMedia, addModule, close, destination, source,
    get node() { return node; },
    frame(samples) {
      const output = new Float32Array(samples.length);
      const active = processor.process([[Float32Array.from(samples)]], [[output]]);
      assert.ok(output.every((sample) => sample === 0), 'the recorder must not play the microphone');
      return active;
    },
    assertReleased() {
      assert.equal(track.stop.mock.callCount(), 1);
      assert.equal(close.mock.callCount(), 1);
      if (node) {
        assert.equal(source.disconnect.mock.callCount(), 1);
        assert.equal(node.disconnect.mock.callCount(), 1);
        assert.equal(node.port.close.mock.callCount(), 1);
      }
    },
  };
}

function start(signal = new AbortController().signal) {
  const recording = [];
  return { ...startLocalSpeechRecording({ signal, onRecording: () => recording.push(true) }), recording };
}

test('requires a secure context and never prompts on an unsupported browser', async (testContext) => {
  assert.equal(canRecordLocalSpeech(), false);
  const fake = browser(testContext, { secure: false });
  assert.equal(canRecordLocalSpeech(), false);
  await assert.rejects(start().audio, /recording is unavailable/i);
  assert.equal(fake.getUserMedia.mock.callCount(), 0);
});

test('requires an AudioWorklet rather than a legacy recording fallback', async (testContext) => {
  const fake = browser(testContext, { withWorklet: false });
  assert.equal(canRecordLocalSpeech(), false);
  await assert.rejects(start().audio, /recording is unavailable/i);
  assert.equal(fake.getUserMedia.mock.callCount(), 0);
});

test('waits for a frame, then finishes once with a mono 16 kHz little-endian WAV', async (testContext) => {
  const fake = browser(testContext);
  assert.equal(canRecordLocalSpeech(), true);
  const attempt = start();
  await flush();
  assert.equal(fake.addModule.mock.calls[0].arguments[0], workletAsset);
  assert.equal(fake.getUserMedia.mock.calls[0].arguments[0].audio, true);
  assert.equal(fake.node.options.channelCount, 1);
  assert.equal(fake.node.options.channelCountMode, 'explicit');
  assert.equal(fake.node.connect.mock.calls[0].arguments[0], fake.destination);
  fake.frame([]);
  await flush();
  assert.deepEqual(attempt.recording, []);
  fake.frame([-2, -2]);
  await flush();
  assert.deepEqual(attempt.recording, [true]);
  fake.frame([-2, 0, 0.5, 1, 2, 2, 2]);
  await flush();
  assert.deepEqual(attempt.recording, [true]);
  attempt.finish();
  attempt.finish();
  assert.equal(fake.track.stop.mock.callCount(), 1);
  const audio = await attempt.audio;
  assert.equal(audio.type, 'audio/wav');
  const bytes = Buffer.from(await audio.arrayBuffer());
  assert.deepEqual(bytes, Buffer.from([
    82, 73, 70, 70, 42, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32,
    16, 0, 0, 0, 1, 0, 1, 0, 128, 62, 0, 0, 0, 125, 0, 0,
    2, 0, 16, 0, 100, 97, 116, 97, 6, 0, 0, 0, 0, 128, 0, 64, 255, 127,
  ]));
  fake.assertReleased();
});

test('resamples 44.1 kHz input across render boundaries without dropping frames', async (testContext) => {
  const fake = browser(testContext, { inputRate: 44100 });
  const attempt = start();
  await flush();
  for (const size of [128, 128, 128, 57]) fake.frame(new Float32Array(size).fill(0.25));
  await flush();
  attempt.finish();
  const bytes = Buffer.from(await (await attempt.audio).arrayBuffer());
  assert.equal(bytes.readUInt32LE(40), 320);
  for (let offset = 44; offset < bytes.length; offset += 2) assert.equal(bytes.readInt16LE(offset), 8192);
  fake.assertReleased();
});

test('stops automatically at 12 seconds of samples and caps the WAV length', async (testContext) => {
  const fake = browser(testContext, { inputRate: 16000 });
  const attempt = start();
  await flush();
  const frame = new Float32Array(128).fill(0.1);
  let frames = 0;
  while (frames < 1510 && fake.frame(frame)) frames += 1;
  assert.equal(frames + 1, 1500);
  assert.equal(fake.frame(frame), false);
  assert.equal((await attempt.audio).size, 384044);
  assert.deepEqual(attempt.recording, [true]);
  fake.assertReleased();
});

test('also stops by wall clock when the audio stream has not produced 12 seconds of samples', async (testContext) => {
  testContext.mock.timers.enable({ apis: ['setTimeout'] });
  const fake = browser(testContext);
  const attempt = start();
  await flush();
  fake.frame(new Float32Array(128).fill(0.1));
  await flush();
  testContext.mock.timers.tick(11999);
  assert.equal(fake.track.stop.mock.callCount(), 0);
  testContext.mock.timers.tick(1);
  assert.equal(fake.track.stop.mock.callCount(), 1);
  assert.ok((await attempt.audio).size > 44);
  fake.assertReleased();
});

test('rejects a near-silent recording but still reports its first audio frame', async (testContext) => {
  const fake = browser(testContext);
  const attempt = start();
  await flush();
  fake.frame(new Float32Array(128).fill(0.0001));
  await flush();
  attempt.finish();
  await assert.rejects(attempt.audio, /no audible microphone input/i);
  assert.deepEqual(attempt.recording, [true]);
  fake.assertReleased();
});

test('finishing before a first frame rejects and releases resources', async (testContext) => {
  const fake = browser(testContext);
  const attempt = start();
  await flush();
  attempt.finish();
  await assert.rejects(attempt.audio, /no microphone audio/i);
  assert.deepEqual(attempt.recording, []);
  fake.assertReleased();
});

test('an already cancelled request never prompts for permission', async (testContext) => {
  const fake = browser(testContext);
  const attempt = start(AbortSignal.abort(new Error('private cancellation reason')));
  await assert.rejects(attempt.audio, { name: 'AbortError', message: 'Recording was cancelled.' });
  assert.equal(fake.getUserMedia.mock.callCount(), 0);
});

test('cancelling while permission is pending stops a late stream without connecting it', async (testContext) => {
  const permission = Promise.withResolvers();
  const fake = browser(testContext, { permission: permission.promise });
  const controller = new AbortController();
  const attempt = start(controller.signal);
  controller.abort();
  await assert.rejects(attempt.audio, { name: 'AbortError' });
  assert.equal(fake.close.mock.callCount(), 1);
  permission.resolve(fake.stream);
  await flush();
  fake.assertReleased();
  assert.equal(fake.source.connect.mock.callCount(), 0);
  assert.deepEqual(attempt.recording, []);
});

test('cancellation during a pending finish rejects instead of handing off audio', async (testContext) => {
  const fake = browser(testContext);
  const controller = new AbortController();
  const attempt = start(controller.signal);
  await flush();
  fake.frame(new Float32Array(128).fill(0.1));
  await flush();
  attempt.finish();
  controller.abort();
  await assert.rejects(attempt.audio, { name: 'AbortError' });
  await flush();
  fake.assertReleased();
});

for (const [errorName, message] of [
  ['NotAllowedError', 'Microphone permission was not granted.'],
  ['NotFoundError', 'No microphone input was available.'],
  ['NotReadableError', 'Microphone recording failed.'],
]) {
  test(`rejects ${errorName} without exposing browser or device details`, async (testContext) => {
    const permission = Promise.withResolvers();
    const fake = browser(testContext, { permission: permission.promise });
    const attempt = start();
    permission.reject(new DOMException('private device information', errorName));
    await assert.rejects(attempt.audio, { message });
    assert.equal(fake.close.mock.callCount(), 1);
    assert.deepEqual(attempt.recording, []);
  });
}

test('rejects and cleans up if a microphone track ends mid-recording', async (testContext) => {
  const fake = browser(testContext);
  const attempt = start();
  await flush();
  fake.frame(new Float32Array(128).fill(0.1));
  await flush();
  fake.track.readyState = 'ended';
  fake.track.dispatchEvent(new Event('ended'));
  await assert.rejects(attempt.audio, /no microphone input/i);
  fake.assertReleased();
});

test('worklet failure releases the microphone and discards captured samples', async (testContext) => {
  const fake = browser(testContext);
  const attempt = start();
  await flush();
  fake.frame(new Float32Array(128).fill(0.1));
  await flush();
  fake.node.dispatchEvent(new Event('processorerror'));
  await assert.rejects(attempt.audio, { message: 'Microphone recording failed.' });
  fake.assertReleased();
});

test('worklet module failure stops an acquired stream', async (testContext) => {
  const moduleReady = Promise.withResolvers();
  const fake = browser(testContext, { moduleReady: moduleReady.promise });
  const attempt = start();
  await flush();
  moduleReady.reject(new Error('private path'));
  await assert.rejects(attempt.audio, { message: 'Microphone recording failed.' });
  fake.assertReleased();
});

test('a pending permission prompt times out and a later stream is still stopped', async (testContext) => {
  testContext.mock.timers.enable({ apis: ['setTimeout'] });
  const permission = Promise.withResolvers();
  const fake = browser(testContext, { permission: permission.promise });
  const attempt = start();
  testContext.mock.timers.tick(12000);
  await assert.rejects(attempt.audio, /microphone setup timed out/i);
  permission.resolve(fake.stream);
  await flush();
  fake.assertReleased();
  assert.equal(fake.source.connect.mock.callCount(), 0);
});

test('a connected microphone that never supplies a frame times out', async (testContext) => {
  testContext.mock.timers.enable({ apis: ['setTimeout'] });
  const fake = browser(testContext);
  const attempt = start();
  await flush();
  testContext.mock.timers.tick(12000);
  await assert.rejects(attempt.audio, /no microphone audio/i);
  assert.deepEqual(attempt.recording, []);
  fake.assertReleased();
});

test('a worklet that never acknowledges finish cannot keep the microphone or context open', async (testContext) => {
  testContext.mock.timers.enable({ apis: ['setTimeout'] });
  const fake = browser(testContext, { stallFinish: true });
  const attempt = start();
  await flush();
  fake.frame(new Float32Array(128).fill(0.1));
  await flush();
  attempt.finish();
  assert.equal(fake.track.stop.mock.callCount(), 1);
  testContext.mock.timers.tick(1000);
  await assert.rejects(attempt.audio, { message: 'Microphone recording failed.' });
  fake.assertReleased();
});
