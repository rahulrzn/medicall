import { expect, test as base } from '@playwright/test';
import { openStore } from '../server/data.mjs';
import { createApp } from '../server/http.mjs';
import { createLocalSpeechProvider } from '../server/voice/local.mjs';
import { openSection, readyVoice, voiceControls } from './demo.mjs';

const utterance = 'What are the clinic hours?';

const test = base.extend({
  localDemo: async ({}, use) => {
    const store = openStore(':memory:');
    let server;
    try {
      await use(async (transcribe, synthesize) => {
        server = createApp({ store, localSpeech: { transcribe, synthesize } });
        await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
        return `http://127.0.0.1:${server.address().port}`;
      });
    } finally {
      if (server?.listening) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      store.close();
    }
  },
});

async function audioFixture(page, { clip, denyOnce = false } = {}) {
  await page.addInitScript(({ clip, denyOnce }) => {
    window.medicallTestInput = [];
    window.medicallTestClipEnded = false;
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      async value() {
        if (denyOnce) {
          denyOnce = false;
          throw new DOMException('Private browser text', 'NotAllowedError');
        }
        const source = new AudioContext();
        const audio = clip ? source.createBufferSource() : source.createOscillator();
        if (audio instanceof AudioBufferSourceNode) {
          audio.buffer = await source.decodeAudioData(Uint8Array.from(atob(clip), (character) => character.charCodeAt(0)).buffer);
        }
        audio.onended = () => { window.medicallTestClipEnded = true; };
        const destination = source.createMediaStreamDestination();
        audio.connect(destination);
        await source.resume();
        window.medicallTestPlayInput = () => {
          window.medicallTestClipEnded = false;
          const start = source.currentTime;
          audio.start(start);
          if (!clip) audio.stop(start + 0.4);
        };
        for (const track of destination.stream.getTracks()) {
          window.medicallTestInput.push(track);
          const stop = track.stop.bind(track);
          track.stop = () => {
            stop();
            void source.close();
          };
        }
        return destination.stream;
      },
    });
  }, { clip, denyOnce });
}

async function enableLocalSpeech(page, origin) {
  await page.goto(`${origin}/#demo`);
  await readyVoice(page);
  const optIn = page.getByRole('checkbox', { name: 'Use local English transcription' });
  await expect(optIn).not.toBeChecked();
  await expect(page.getByText('Audio stays on this computer', { exact: false })).toBeVisible();
  await optIn.check();
}

async function startRecording(page) {
  await page.getByRole('button', { name: 'Record locally', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /recording locally/i })).toBeVisible();
}

async function finishWithAudio(page) {
  await page.evaluate(() => window.medicallTestPlayInput());
  await expect.poll(() => page.evaluate(() => window.medicallTestClipEnded)).toBe(true);
  await page.getByRole('button', { name: 'Finish recording', exact: true }).click();
}

async function overview(page, origin) {
  const response = await page.request.get(`${origin}/api/overview`);
  await expect(response).toBeOK();
  return response.json();
}

function testWave() {
  const sampleRate = 16_000;
  const bytes = 4 * sampleRate * 2;
  const audio = Buffer.alloc(44 + bytes);
  audio.write('RIFF', 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write('WAVEfmt ', 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(sampleRate, 24);
  audio.writeUInt32LE(sampleRate * 2, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write('data', 36);
  audio.writeUInt32LE(bytes, 40);
  for (let offset = 44; offset < audio.length; offset += 2) audio.writeInt16LE(Math.round(Math.sin(offset / 12) * 2000), offset);
  return audio;
}

async function observeReplyAudio(page) {
  await page.addInitScript(() => {
    const audio = window.Audio;
    const playback = { started: 0, browser: 0, elements: [] };
    window.medicallTestPlayback = playback;
    window.Audio = class extends audio {
      constructor(...args) {
        super(...args);
        this.muted = true;
        this.addEventListener('playing', () => { playback.started += 1; });
        playback.elements.push(this);
      }
    };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [],
      speak: () => { playback.browser += 1; },
      cancel: () => {},
    } });
  });
}

test('local reply audio waits for opt-in and stops on reset without using browser synthesis', async ({ page, localDemo }, testInfo) => {
  const replies = [];
  const origin = await localDemo(async () => ({ text: utterance }), async ({ text, language }) => {
    replies.push({ text, language });
    return testWave();
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await observeReplyAudio(page);
  await enableLocalSpeech(page, origin);
  const readAloud = page.getByRole('button', { name: 'Read replies aloud locally', exact: true });
  await expect(readAloud).toHaveAttribute('aria-pressed', 'false');
  expect(replies).toHaveLength(0);
  await readAloud.click();
  await expect.poll(() => page.evaluate(() => window.medicallTestPlayback.started)).toBe(1);
  const status = page.locator('.medical-voice__speech-status');
  await expect(status).toHaveText(/reading the receptionist.*reply locally/i);
  await page.screenshot({ path: testInfo.outputPath('local-reply-mobile.png'), fullPage: true });
  expect(replies).toEqual([{ text: expect.stringContaining('automated receptionist'), language: 'en' }]);
  await page.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect(readAloud).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => {
    const playback = window.medicallTestPlayback;
    return { released: playback.elements.every((element) => element.paused && !element.hasAttribute('src')), browser: playback.browser };
  })).toEqual({ released: true, browser: 0 });
  expect(replies).toHaveLength(1);
});

test('stopping a pending local reply aborts synthesis; failure keeps the conversation usable', async ({ page, localDemo }) => {
  let attempts = 0;
  let aborted = false;
  const origin = await localDemo(async () => ({ text: utterance }), async ({ signal }) => {
    attempts += 1;
    if (attempts > 1) throw new Error('Private engine error');
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    aborted = true;
    return testWave();
  });
  await observeReplyAudio(page);
  await enableLocalSpeech(page, origin);
  const readAloud = page.getByRole('button', { name: 'Read replies aloud locally', exact: true });
  const status = page.locator('.medical-voice__speech-status');
  await readAloud.click();
  await expect(status).toHaveText(/preparing local reply audio/i);
  await expect.poll(() => attempts).toBe(1);
  await page.getByRole('button', { name: 'Stop audio', exact: true }).click();
  await expect.poll(() => aborted).toBe(true);
  await expect(readAloud).toHaveAttribute('aria-pressed', 'false');
  await readAloud.click();
  await expect(status).toHaveText(/local reply audio is unavailable/i);
  await expect(readAloud).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => window.medicallTestPlayback.browser)).toBe(0);
  const { message, send } = voiceControls(page);
  await message.fill(utterance);
  await send.click();
  const { clinic } = await overview(page, origin);
  await expect(page.getByRole('log').getByText(clinic.faqs.find(({ id }) => id === 'hours').answer, { exact: true })).toBeVisible();
  expect(attempts).toBe(2);
});

test('blocked autoplay offers manual playback without requesting audio twice', async ({ page, localDemo }, testInfo) => {
  let requests = 0;
  const origin = await localDemo(async () => ({ text: utterance }), async () => {
    requests += 1;
    return testWave();
  });
  await page.setViewportSize({ width: 320, height: 720 });
  await observeReplyAudio(page);
  await page.addInitScript(() => {
    const nativePlay = HTMLAudioElement.prototype.play;
    let first = true;
    HTMLAudioElement.prototype.play = function () {
      if (first) {
        first = false;
        return Promise.reject(new DOMException('User gesture needed', 'NotAllowedError'));
      }
      return nativePlay.call(this);
    };
  });
  await enableLocalSpeech(page, origin);
  await page.getByRole('button', { name: 'Read replies aloud locally', exact: true }).click();
  const play = page.getByRole('button', { name: 'Play reply', exact: true });
  await expect(play).toBeEnabled();
  expect(await page.evaluate(() => window.medicallTestPlayback.started)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(page.getByRole('link', { name: 'Skip to main content' })).not.toBeInViewport();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('local-reply-manual-mobile.png'), fullPage: true });
  await play.click();
  await expect.poll(() => page.evaluate(() => window.medicallTestPlayback.started)).toBe(1);
  expect(requests).toBe(1);
  await page.getByRole('button', { name: 'Stop audio', exact: true }).click();
  await expect(play).toBeHidden();
});

test('busy playback keeps read-aloud armed for retry or Stop', async ({ page, localDemo }) => {
  let responses = 0;
  const origin = await localDemo(async () => ({ text: utterance }), async () => testWave());
  await observeReplyAudio(page);
  await page.route('**/api/speech/local/playback', (route) => {
    responses += 1;
    return responses <= 2 ? route.fulfill({ status: 429, json: { code: 'speech_busy' } }) : route.continue();
  });
  await enableLocalSpeech(page, origin);
  const readAloud = page.getByRole('button', { name: 'Read replies aloud locally', exact: true });
  const retry = page.getByRole('button', { name: 'Retry reply audio', exact: true });
  await readAloud.click();
  await expect(retry).toBeEnabled();
  await expect(readAloud).toHaveAttribute('aria-pressed', 'true');
  await retry.click();
  await expect.poll(() => responses).toBe(2);
  await expect(retry).toBeEnabled();
  await page.getByRole('button', { name: 'Stop audio', exact: true }).click();
  await expect(retry).toBeHidden();
  await expect(readAloud).toHaveAttribute('aria-pressed', 'false');
  await readAloud.click();
  await expect.poll(() => page.evaluate(() => window.medicallTestPlayback.started)).toBe(1);
});

test('local AudioWorklet produces WAV and only fills an editable draft', async ({ page, localDemo }, testInfo) => {
  const received = [];
  const origin = await localDemo(async ({ audio, language }) => {
    received.push({ audio, language });
    return { text: utterance };
  });
  await audioFixture(page);
  await enableLocalSpeech(page, origin);
  await startRecording(page);
  const before = await overview(page, origin);
  const uploads = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/speech/local')) uploads.push(request);
  });
  await finishWithAudio(page);
  const { message, send } = voiceControls(page);
  await expect(message).toHaveValue(utterance);
  await page.screenshot({ path: testInfo.outputPath('local-speech-desktop.png') });
  expect(uploads).toHaveLength(1);
  expect(received).toHaveLength(1);
  const [{ audio, language }] = received;
  expect(language).toBe('en');
  expect(audio.subarray(0, 4).toString()).toBe('RIFF');
  expect(audio.subarray(8, 12).toString()).toBe('WAVE');
  expect(audio.readUInt16LE(22)).toBe(1);
  expect(audio.readUInt32LE(24)).toBe(16_000);
  expect(audio.readUInt16LE(34)).toBe(16);
  expect(audio.length).toBeLessThanOrEqual(384_044);
  expect(await page.evaluate(() => window.medicallTestInput.map((track) => track.readyState))).toEqual(['ended']);
  expect((await overview(page, origin)).calls).toEqual(before.calls);
  await expect(page.getByRole('log').getByText(utterance, { exact: true })).toHaveCount(0);
  await send.click();
  const hours = before.clinic.faqs.find(({ id }) => id === 'hours').answer;
  await expect(page.getByRole('log').getByText(hours, { exact: true })).toBeVisible();
  await expect.poll(async () => (await overview(page, origin)).calls.length).toBe(before.calls.length + 1);
});

test('stopping or leaving the local recording releases capture without transmitting audio', async ({ page, localDemo }, testInfo) => {
  let transmissions = 0;
  const origin = await localDemo(async () => { transmissions += 1; return { text: utterance }; });
  await page.setViewportSize({ width: 390, height: 844 });
  await audioFixture(page);
  await enableLocalSpeech(page, origin);
  await startRecording(page);
  await expect(page.getByRole('button', { name: 'Read replies aloud' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('local-speech-mobile.png') });
  await page.getByRole('button', { name: 'Stop audio', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.medicallTestInput.map((track) => track.readyState))).toEqual(['ended']);
  await expect(voiceControls(page).message).toHaveValue('');
  await page.getByRole('button', { name: 'Record locally', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /recording locally/i })).toBeVisible();
  await openSection(page, 'Dashboard');
  await expect.poll(() => page.evaluate(() => window.medicallTestInput.map((track) => track.readyState))).toEqual(['ended', 'ended']);
  expect(transmissions).toBe(0);
});

test('permission and provider failures are recoverable, and Stop discards in-flight transcription', async ({ page, localDemo }) => {
  let attempts = 0;
  let aborted = false;
  const origin = await localDemo(async ({ signal }) => {
    attempts += 1;
    if (attempts === 1) throw new Error('Private provider text');
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    aborted = true;
    return { text: utterance };
  });
  await audioFixture(page, { denyOnce: true });
  await enableLocalSpeech(page, origin);
  await page.getByRole('button', { name: 'Record locally', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /microphone permission was not granted/i })).toBeVisible();
  expect(attempts).toBe(0);

  await startRecording(page);
  await finishWithAudio(page);
  await expect(page.getByRole('status').filter({ hasText: /local transcription is unavailable/i })).toBeVisible();

  await startRecording(page);
  await finishWithAudio(page);
  await expect(page.getByRole('status').filter({ hasText: /transcribing on this computer/i })).toBeVisible();
  await expect.poll(() => attempts).toBe(2);
  await page.getByRole('button', { name: 'Stop audio', exact: true }).click();
  await expect.poll(() => aborted).toBe(true);
  const { message, send } = voiceControls(page);
  await expect(message).toHaveValue('');
  await message.fill(utterance);
  await send.click();
  const { clinic } = await overview(page, origin);
  await expect(page.getByRole('log').getByText(clinic.faqs.find(({ id }) => id === 'hours').answer, { exact: true })).toBeVisible();
});

const smokeUrl = process.env.MEDICALL_LOCAL_SPEECH_SMOKE_URL;
test('Chromium plays reply audio generated by the real local eSpeak sidecar', async ({ page, localDemo }, testInfo) => {
  test.skip(!smokeUrl, 'Set MEDICALL_LOCAL_SPEECH_SMOKE_URL to the running loopback speech sidecar.');
  const provider = createLocalSpeechProvider({ baseUrl: smokeUrl });
  const origin = await localDemo(provider.transcribe, provider.synthesize);
  await observeReplyAudio(page);
  await enableLocalSpeech(page, origin);
  const readAloud = page.getByRole('button', { name: 'Read replies aloud locally', exact: true });
  const response = page.waitForResponse((reply) => reply.url() === `${origin}/api/speech/local/playback`);
  await readAloud.click();
  const wav = await response;
  expect(wav.ok()).toBe(true);
  expect(wav.headers()['content-type']).toBe('audio/wav');
  expect((await wav.body()).subarray(0, 4).toString()).toBe('RIFF');
  await expect.poll(() => page.evaluate(() => window.medicallTestPlayback.started)).toBe(1);
  const { clinic } = await overview(page, origin);
  const answer = clinic.faqs.find(({ id }) => id === 'hours').answer;
  const { message, send } = voiceControls(page);
  await message.fill(utterance);
  const answerResponse = page.waitForResponse((reply) => reply.url() === `${origin}/api/speech/local/playback`);
  await send.click();
  await expect(page.getByRole('log').getByText(answer, { exact: true })).toBeVisible();
  const answerAudio = await answerResponse;
  expect(answerAudio.ok()).toBe(true);
  expect(answerAudio.request().postDataJSON()).toEqual({ text: answer });
  await expect.poll(() => page.evaluate(() => window.medicallTestPlayback.started)).toBe(2);
  await expect(page.locator('.medical-voice__speech-status')).toHaveText(/reading the receptionist.*reply locally/i);
  await page.screenshot({ path: testInfo.outputPath('local-reply-desktop.png') });
  await openSection(page, 'Dashboard');
  expect(await page.evaluate(() => {
    const playback = window.medicallTestPlayback;
    return { released: playback.elements.every((element) => element.paused && !element.hasAttribute('src')), browser: playback.browser };
  })).toEqual({ released: true, browser: 0 });
});

test('synthetic English audio reaches the real model and a corrected draft answers a FAQ', async ({ page, localDemo }) => {
  test.skip(!smokeUrl, 'Set MEDICALL_LOCAL_SPEECH_SMOKE_URL to the running loopback speech sidecar.');
  const provider = createLocalSpeechProvider({ baseUrl: smokeUrl });
  const clip = await provider.synthesize({ language: 'en', text: utterance });
  const origin = await localDemo(provider.transcribe);
  await audioFixture(page, { clip: clip.toString('base64') });
  await enableLocalSpeech(page, origin);
  await startRecording(page);
  await finishWithAudio(page);
  const { message, send } = voiceControls(page);
  await expect(message).toHaveValue(/^what are the\b/i, { timeout: 15_000 });
  const recognized = await message.inputValue();
  await expect(page.getByRole('log').getByText(recognized, { exact: true })).toHaveCount(0);
  await message.fill(utterance);
  await send.click();
  const { clinic } = await overview(page, origin);
  await expect(page.getByRole('log').getByText(utterance, { exact: true })).toBeVisible();
  await expect(page.getByRole('log').getByText(clinic.faqs.find(({ id }) => id === 'hours').answer, { exact: true })).toBeVisible();
});
