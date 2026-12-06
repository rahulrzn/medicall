import { expect, test } from '@playwright/test';
import { openSection, overview, readyVoice, voiceControls } from './demo.mjs';

async function installSpeechMock(page) {
  await page.addInitScript(() => {
    window.mockCaptures = [];
    class MockSpeechRecognition {
      start() {
        this.capture = { aborts: 0, lateResult: this.onresult };
        window.mockCaptures.push(this.capture);
        window.mockSpeechRecognition = {
          language: this.lang,
          event: (event) => this[`on${event}`]?.(),
          fail: (error) => this.onerror?.({ error }),
          emit: (transcript, isFinal) => this.onresult?.({
            resultIndex: 0,
            results: [{ isFinal, length: 1, 0: { transcript } }],
          }),
        };
      }

      abort() { this.capture.aborts += 1; }
    }

    for (const name of ['SpeechRecognition', 'webkitSpeechRecognition']) {
      Object.defineProperty(window, name, { configurable: true, value: MockSpeechRecognition });
    }
  });
}

test('en-IN microphone recognition drafts a question and answers only after Send', async ({ page }) => {
  await installSpeechMock(page);
  await page.goto('/#demo');
  await readyVoice(page);
  const question = 'Where is the clinic?';
  const { clinic } = await overview(page);
  const answer = clinic.faqs.find(({ id }) => id === 'location')?.answer;
  expect(answer, 'The fictional clinic has a location FAQ').toEqual(expect.any(String));

  const { message, send } = voiceControls(page);
  const conversation = page.getByRole('log', { name: /demo conversation/i });
  await page.getByRole('button', { name: 'Start microphone', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.mockSpeechRecognition?.language)).toBe('en-IN');
  await expect(page.getByRole('button', { name: 'Requesting microphone', exact: true })).toBeDisabled();
  await page.evaluate(() => window.mockSpeechRecognition.event('audiostart'));
  await expect(page.getByRole('button', { name: 'Listening', exact: true })).toBeDisabled();

  await page.evaluate(() => window.mockSpeechRecognition.emit('where is', false));
  await expect(message).toHaveValue('');
  await page.evaluate(() => window.mockSpeechRecognition.event('audioend'));
  await expect(page.getByRole('button', { name: 'Processing speech', exact: true })).toBeDisabled();
  await page.evaluate((text) => window.mockSpeechRecognition.emit(text, true), question);
  await expect(message).toHaveValue(question);
  await expect(conversation.getByText(question, { exact: true })).toHaveCount(0);
  await expect(conversation.getByText(answer, { exact: true })).toHaveCount(0);

  await send.click();
  await expect(conversation.getByText(question, { exact: true })).toBeVisible();
  await expect(conversation.getByText(answer, { exact: true })).toBeVisible();
});

test('keyboard focus follows microphone start, stop and capture errors', async ({ page }) => {
  await installSpeechMock(page);
  await page.goto('/#demo');
  await readyVoice(page);
  const start = page.getByRole('button', { name: 'Start microphone', exact: true });
  const stop = page.getByRole('button', { name: 'Stop audio', exact: true });
  const { message } = voiceControls(page);

  await start.press('Enter');
  await expect(stop).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(start).toBeEnabled();
  await expect(message).toBeFocused();

  await start.press('Space');
  await expect(stop).toBeFocused();
  await page.evaluate(() => window.mockSpeechRecognition.fail('not-allowed'));
  await expect(page.getByText(/allow microphone access in this site’s permissions/i)).toBeVisible();
  await expect(message).toBeFocused();
});

test('permission denial, missing input, silence and stuck recognition are recoverable', async ({ page }) => {
  await installSpeechMock(page);
  await page.clock.install();
  await page.goto('/#demo');
  await readyVoice(page);
  const start = page.getByRole('button', { name: 'Start microphone', exact: true });
  const status = page.locator('.medical-voice__speech-status');
  for (const [error, message] of [
    ['not-allowed', /allow microphone access in this site’s permissions/i],
    ['audio-capture', /no usable microphone/i],
    ['no-speech', /no speech was captured/i],
    ['network', /speech service couldn’t connect/i],
  ]) {
    await start.click();
    await page.evaluate((code) => window.mockSpeechRecognition.fail(code), error);
    await expect(status).toHaveText(message);
  }

  await start.click();
  await page.clock.fastForward(31_000);
  await expect(status).toHaveText(/timed out waiting for the microphone/i);
  await start.click();
  await page.evaluate(() => {
    window.mockSpeechRecognition.event('audiostart');
    window.mockSpeechRecognition.event('audioend');
  });
  await page.clock.fastForward(11_000);
  await expect(status).toHaveText(/timed out processing speech/i);
  await expect(start).toBeEnabled();
  expect(await page.evaluate(() => window.mockCaptures.map(({ aborts }) => aborts))).toEqual([1, 1, 1, 1, 1, 1]);
});

test('stopping, resetting and leaving the demo release capture and discard stale results', async ({ page }) => {
  await installSpeechMock(page);
  await page.goto('/#demo');
  await readyVoice(page);
  const start = page.getByRole('button', { name: 'Start microphone', exact: true });
  await start.click();
  await expect(page.getByRole('button', { name: 'Requesting microphone' })).toBeDisabled();
  await page.getByRole('button', { name: 'Stop audio' }).click();
  await start.click();
  await page.evaluate(() => window.mockCaptures[0].lateResult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'Stale result' } }] }));
  await expect(voiceControls(page).message).toHaveValue('');
  await page.getByRole('button', { name: 'Start over', exact: true }).click();
  await start.click();
  await openSection(page, 'Dashboard');
  await expect.poll(() => page.evaluate(() => window.mockCaptures.map(({ aborts }) => aborts))).toEqual([1, 1, 1]);
});

test('missing browser recognition and an insecure context keep the text fallback usable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: undefined });
    Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: undefined });
  });
  await page.goto('/#demo');
  await readyVoice(page);
  const status = page.locator('.medical-voice__speech-status');
  await expect(status).toHaveText(/browser doesn’t support microphone recognition/i);
  const { message, send } = voiceControls(page);
  await message.fill('What are the clinic hours?');
  await expect(send).toBeEnabled();
  await page.addInitScript(() => Object.defineProperty(window, 'isSecureContext', { value: false }));
  await page.reload();
  await readyVoice(page);
  await expect(status).toHaveText(/open medicall over HTTPS or localhost/i);
  await expect(message).toBeEnabled();
});

test('playback starts only after synthesis reports it, then releases before capture', async ({ page }) => {
  await installSpeechMock(page);
  await page.addInitScript(() => {
    const playback = { cancels: 0, utterance: null };
    window.mockPlayback = playback;
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [],
      speak: (utterance) => { playback.utterance = utterance; },
      cancel: () => { playback.cancels += 1; },
    } });
  });
  await page.goto('/#demo');
  await readyVoice(page);
  const status = page.locator('.medical-voice__speech-status');
  await page.getByRole('button', { name: 'Read replies aloud' }).click();
  await expect(status).toHaveText(/waiting for reply audio to start/i);
  await page.evaluate(() => window.mockPlayback.utterance.onstart?.());
  await expect(status).toHaveText(/reading the receptionist’s reply/i);

  await page.getByRole('button', { name: 'Start microphone', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Read replies aloud' })).toBeDisabled();
  expect(await page.evaluate(() => window.mockPlayback.cancels)).toBe(1);
  await page.getByRole('button', { name: 'Stop audio' }).click();
  await expect(page.getByRole('button', { name: 'Read replies aloud' })).toBeEnabled();
});
