import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loadReceptionistConfig } from '../server/ai/config.mjs';
import { createReceptionist } from '../server/ai/receptionist.mjs';
import { createApp } from '../server/http.mjs';
import { openStore } from '../server/data.mjs';
import { readyVoice, sendVoice, voiceControls } from './demo.mjs';

let store;
let server;
let root;
const providerInputs = [];
const consentIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const canonicalPrompts = /(?:approved|canonical) (?:fictional )?(?:example prompts|examples|prompts)/i;
const fictionalPrompts = /fictional prompts/i;
const localOllama = /local Ollama|Ollama (?:running )?on (?:the )?(?:app )?server/i;

async function startFixture(store, config) {
  const server = createApp({
    store, dist: process.env.MEDICALL_AI_QA_DIST,
    receptionist: createReceptionist({ store, ...config }), aiPreview: config.aiPreview,
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  return { server, root: `http://127.0.0.1:${server.address().port}` };
}

function isTurn(request) {
  return request.method() === 'POST' && new URL(request.url()).pathname === '/api/receptionist/turn';
}

function recordTurns(page) {
  const turns = [];
  page.on('request', (request) => {
    if (isTurn(request)) turns.push(request.postDataJSON());
  });
  return turns;
}

async function openVoice(page, origin) {
  const directory = page.waitForResponse((response) =>
    response.request().method() === 'GET' && response.url() === `${origin}/api/clinic`);
  await page.goto(`${origin}/#demo`);
  await readyVoice(page);
  const response = await directory;
  expect(response.status()).toBe(200);
  return (await response.json()).aiPreview;
}

async function expectDisclosure(page, provider, prompts) {
  const optIn = page.getByRole('checkbox', { name: /try ai/i });
  const privacy = page.locator('.medical-voice__privacy');
  await expect(optIn).toHaveAccessibleName(provider);
  await expect(optIn).toHaveAccessibleName(prompts);
  await expect(privacy).toContainText(provider);
  await expect(privacy).toContainText(prompts);
  await expect(privacy).toContainText(/fictional clinic (?:context|data|facts|directory|information)/i);
  await expect(privacy).toContainText(/tool results/i);
  return optIn;
}

test.beforeAll(async () => {
  store = openStore(':memory:');
  const config = loadReceptionistConfig({
    host: '127.0.0.1',
    env: { MEDICALL_AI_MODE: 'synthetic_preview', OPENAI_API_KEY: 'not-a-live-key', OPENAI_MODEL: 'fixture' },
    async fetchImpl(_url, { body }) {
      const { input } = JSON.parse(body);
      if (input.length !== 1) return Response.json({ output: [] });
      const [{ content }] = input;
      providerInputs.push(content);
      const name = content === 'Where is the clinic?' ? 'get_clinic_location' : 'get_clinic_hours';
      return Response.json({ output: [{ type: 'function_call', name, call_id: 'fact', arguments: '{}' }] });
    },
  });
  ({ server, root } = await startFixture(store, config));
});

test.afterAll(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  store?.close();
});

test('typed and dictated submissions share the opt-in AI endpoint and canonical data boundary', async ({ page }) => {
  await page.addInitScript(() => {
    class ControlledRecognition {
      start() {
        this.onaudiostart?.();
        window.medicallTestSpeech = (transcript) => this.onresult?.({
          resultIndex: 0,
          results: [{ isFinal: true, 0: { transcript } }],
        });
      }
      abort() {}
    }
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: ControlledRecognition });
    Object.defineProperty(window, 'webkitSpeechRecognition', { configurable: true, value: ControlledRecognition });
  });
  const turns = recordTurns(page);
  const preview = await openVoice(page, root);
  expect(preview).toEqual({ provider: 'openai', egress: 'canonical_examples', consentId: expect.stringMatching(consentIdPattern) });
  const optIn = await expectDisclosure(page, /OpenAI/i, canonicalPrompts);
  const { clinic } = store.directory();
  const hours = clinic.faqs.find(({ id }) => id === 'hours').answer;
  await expect(optIn).not.toBeChecked();
  await sendVoice(page, 'What are the clinic hours?', hours);
  expect(providerInputs).toEqual([]);
  expect(turns).toEqual([]);

  await optIn.check();
  await sendVoice(page, 'What are the clinic hours?', `Clinic hours: ${hours}`);
  expect(providerInputs).toEqual(['What are the clinic hours?']);
  expect(turns).toEqual([expect.objectContaining({ consentId: preview.consentId, message: 'What are the clinic hours?', synthetic: true })]);

  await page.getByRole('button', { name: 'Start microphone', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Listening', exact: true })).toBeDisabled();
  await page.evaluate(() => window.medicallTestSpeech('Where is the clinic?'));
  const { message, send } = voiceControls(page);
  await expect(message).toHaveValue('Where is the clinic?');
  expect(providerInputs).toHaveLength(1);
  expect(turns).toHaveLength(1);
  await send.click();
  const faq = clinic.faqs.find(({ id }) => id === 'location');
  await expect(page.getByRole('log').getByText(faq.answer, { exact: true })).toBeVisible();
  expect(providerInputs).toEqual(['What are the clinic hours?', 'Where is the clinic?']);

  await sendVoice(page, 'when are you open?', hours);
  expect(providerInputs).toHaveLength(2);
  expect(turns.map(({ message, consentId }) => [message, consentId])).toEqual([
    ['What are the clinic hours?', preview.consentId], ['Where is the clinic?', preview.consentId],
    ['when are you open?', preview.consentId],
  ]);
  await page.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect(optIn).not.toBeChecked();
});

for (const [name, overrides, providerLabel, acceptsFreeForm] of [
  ['local Ollama', {}, localOllama, true],
  ['remote Ollama', { OLLAMA_BASE_URL: 'https://fixture-gateway.test', OLLAMA_BEARER_TOKEN: 'fixture-gateway-token' },
    /remote Ollama/i, false],
]) {
  test(`${name} consent matches the actual fictional prompt boundary`, async ({ page }) => {
    const store = openStore(':memory:');
    let fixture;
    try {
      const messages = [];
      const config = loadReceptionistConfig({
        host: '127.0.0.1',
        env: { MEDICALL_AI_MODE: 'synthetic_preview', MEDICALL_AI_PROVIDER: 'ollama', OLLAMA_MODEL: 'fixture-model', ...overrides },
        async fetchImpl(_url, { body }) {
          messages.push(JSON.parse(body).messages.at(-1).content);
          return Response.json({ done: true, message: { role: 'assistant', content: '' } });
        },
      });
      fixture = await startFixture(store, config);
      const turns = recordTurns(page);
      const preview = await openVoice(page, fixture.root);
      expect(preview).toEqual({ provider: 'ollama', egress: acceptsFreeForm ? 'loopback_fictional_prompts' : 'canonical_examples',
        consentId: expect.stringMatching(consentIdPattern) });
      const optIn = await expectDisclosure(page, providerLabel, acceptsFreeForm ? fictionalPrompts : canonicalPrompts);
      await expect(optIn).not.toBeChecked();
      await expect(page.getByText(/OpenAI|fixture-gateway|fixture-model/i)).toHaveCount(0);

      const canonical = 'What are the clinic hours?';
      const freeForm = 'when are you open?';
      const hours = store.directory().clinic.faqs.find(({ id }) => id === 'hours').answer;
      await sendVoice(page, canonical, hours);
      expect(messages).toEqual([]);
      expect(turns).toEqual([]);
      await optIn.check();
      await sendVoice(page, freeForm, hours);
      await sendVoice(page, '  WHAT ARE THE CLINIC HOURS  ', hours);
      expect(messages).toEqual(acceptsFreeForm ? [freeForm, 'WHAT ARE THE CLINIC HOURS'] : [canonical]);
      expect(turns.map(({ message, consentId }) => [message, consentId])).toEqual([
        [freeForm, preview.consentId], ['WHAT ARE THE CLINIC HOURS', preview.consentId],
      ]);
    } finally {
      if (fixture?.server.listening) await new Promise((resolve) => fixture.server.close(resolve));
      store.close();
    }
  });
}

for (const [description, aiPreview] of [
  ['missing metadata', undefined],
  ['missing consent ID', { provider: 'openai', egress: 'canonical_examples' }],
  ['non-UUID consent ID', { provider: 'openai', egress: 'canonical_examples', consentId: 'not-a-uuid' }],
  ['unknown provider', { provider: 'unknown', egress: 'canonical_examples', consentId: randomUUID() }],
  ['incompatible egress policy', { provider: 'openai', egress: 'loopback_fictional_prompts', consentId: randomUUID() }],
]) {
  test(`${description} hides AI opt-in and keeps typed guided mode usable`, async ({ page }) => {
    const turns = recordTurns(page);
    await page.route('**/api/clinic', async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      await route.fulfill({ response, json: { ...data, aiAvailable: true, aiPreview } });
    });
    await openVoice(page, root);
    await expect(page.getByRole('checkbox', { name: /try ai/i })).toHaveCount(0);
    await expect(page.locator('.medical-voice__privacy')).not.toContainText(/OpenAI|Ollama/i);
    const hours = store.directory().clinic.faqs.find(({ id }) => id === 'hours').answer;
    await sendVoice(page, 'What are the clinic hours?', hours);
    await expect(page.getByRole('log').getByText(hours, { exact: true })).toBeVisible();
    expect(turns).toEqual([]);
  });
}

test('stale provider consent clears opt-in, reloads disclosure, and does not retry the AI turn', async ({ page }) => {
  const turns = recordTurns(page);
  const stalePreview = { provider: 'ollama', egress: 'loopback_fictional_prompts', consentId: randomUUID() };
  const directoryReads = [];
  let serveStale = true;
  await page.route('**/api/clinic', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const aiPreview = serveStale ? stalePreview : data.aiPreview;
    directoryReads.push(aiPreview);
    await route.fulfill({ response, json: { ...data, aiPreview } });
  });

  expect(await openVoice(page, root)).toEqual(stalePreview);
  const optIn = await expectDisclosure(page, localOllama, fictionalPrompts);
  await expect(optIn).not.toBeChecked();
  await optIn.check();

  const providerCallsBefore = providerInputs.length;
  const directoryReadsBefore = directoryReads.length;
  const message = 'What are the clinic hours?';
  const hours = store.directory().clinic.faqs.find(({ id }) => id === 'hours').answer;
  const guidedReplies = page.getByRole('log').getByText(hours, { exact: true });
  serveStale = false;
  const rejected = page.waitForResponse((response) => isTurn(response.request()));
  await sendVoice(page, message, hours);
  const response = await rejected;
  expect(response.status()).toBe(409);
  expect(await response.json()).toMatchObject({ code: 'ai_consent_changed' });
  await expect(guidedReplies).toHaveCount(1);

  await expect.poll(() => directoryReads.length).toBeGreaterThan(directoryReadsBefore);
  const refreshed = directoryReads.at(-1);
  expect(refreshed).toEqual({ provider: 'openai', egress: 'canonical_examples', consentId: expect.stringMatching(consentIdPattern) });
  expect(refreshed.consentId).not.toBe(stalePreview.consentId);
  const refreshedOptIn = await expectDisclosure(page, /OpenAI/i, canonicalPrompts);
  await expect(refreshedOptIn).not.toBeChecked();
  await expect(page.locator('.medical-voice__privacy')).not.toContainText(/Ollama/i);

  await sendVoice(page, message, hours);
  await expect(guidedReplies).toHaveCount(2);
  const staleTurn = expect.objectContaining({ consentId: stalePreview.consentId, message, synthetic: true });
  expect(turns).toEqual([staleTurn]);
  expect(providerInputs).toHaveLength(providerCallsBefore);

  await refreshedOptIn.check();
  expect(turns).toEqual([staleTurn]);
  await sendVoice(page, message, `Clinic hours: ${hours}`);
  expect(turns).toEqual([staleTurn, expect.objectContaining({ consentId: refreshed.consentId, message, synthetic: true })]);
  expect(providerInputs.slice(providerCallsBefore)).toEqual([message]);
});
