import { expect, test } from '@playwright/test';
import { overview, readyVoice, voiceControls } from './demo.mjs';

test('en-IN microphone recognition drafts a question and answers only after Send', async ({ page }) => {
  await page.addInitScript(() => {
    class MockSpeechRecognition {
      start() {
        window.mockSpeechRecognition = {
          language: this.lang,
          emit: (transcript, isFinal) => this.onresult?.({
            resultIndex: 0,
            results: [{ isFinal, length: 1, 0: { transcript } }],
          }),
        };
      }

      abort() {}
    }

    for (const name of ['SpeechRecognition', 'webkitSpeechRecognition']) {
      Object.defineProperty(window, name, { configurable: true, value: MockSpeechRecognition });
    }
  });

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
  await expect(page.getByRole('button', { name: 'Listening', exact: true })).toBeDisabled();

  await page.evaluate(() => window.mockSpeechRecognition.emit('where is', false));
  await expect(message).toHaveValue('');
  await page.evaluate((text) => window.mockSpeechRecognition.emit(text, true), question);
  await expect(message).toHaveValue(question);
  await expect(conversation.getByText(question, { exact: true })).toHaveCount(0);
  await expect(conversation.getByText(answer, { exact: true })).toHaveCount(0);

  await send.click();
  await expect(conversation.getByText(question, { exact: true })).toBeVisible();
  await expect(conversation.getByText(answer, { exact: true })).toBeVisible();
});
