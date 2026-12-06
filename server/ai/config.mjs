import { createOpenAIProvider } from './providers/openai.mjs';
import { createOllamaProvider } from './providers/ollama.mjs';

const examples = [
  'What are the clinic hours?', 'What are your hours?', 'Where is the clinic?',
  'What are the consultation fees?', 'What services do you offer?', 'How can I reach reception?',
  'What is the appointment policy?', 'Check availability', 'Book an appointment', 'Talk to staff',
  'Could you find me a time to come in?', 'Can someone get in touch?',
];
const exampleKey = (message) => message.trim().toLowerCase().replace(/[?!.]$/u, '').trimEnd();
const approvedMessages = new Map(examples.map((example) => [exampleKey(example), example]));
const safeExample = (message) => approvedMessages.get(exampleKey(message));

export function loadReceptionistConfig({ env = process.env, host, publicOrigin, fetchImpl }) {
  const mode = env.MEDICALL_AI_MODE || 'off';
  if (mode === 'off') return null;
  if (mode !== 'synthetic_preview') throw new Error('Set MEDICALL_AI_MODE to off or synthetic_preview.');
  if (publicOrigin || !['127.0.0.1', '::1'].includes(host)) throw new Error('The synthetic AI preview requires a loopback-only Node server.');
  const selected = env.MEDICALL_AI_PROVIDER || 'openai';
  if (selected === 'ollama') {
    const provider = createOllamaProvider({ baseUrl: env.OLLAMA_BASE_URL?.trim() || undefined,
      model: env.OLLAMA_MODEL?.trim(), token: env.OLLAMA_BEARER_TOKEN?.trim() || undefined, fetchImpl });
    const loopback = provider.isLoopback;
    return {
      provider,
      structuredTools: loopback,
      allowMessage: loopback ? (message) => message : safeExample,
      aiPreview: { provider: 'ollama', egress: loopback ? 'loopback_fictional_prompts' : 'canonical_examples' },
    };
  }
  if (selected !== 'openai') throw new Error('Set MEDICALL_AI_PROVIDER to openai or ollama.');
  const apiKey = env.OPENAI_API_KEY?.trim();
  const model = env.OPENAI_MODEL?.trim();
  if (!apiKey || !model) throw new Error('Set server-side OPENAI_API_KEY and OPENAI_MODEL to enable the synthetic AI preview.');
  return {
    provider: createOpenAIProvider({ apiKey, model, fetchImpl, timeoutMs: 6500 }),
    allowMessage: safeExample,
    aiPreview: { provider: 'openai', egress: 'canonical_examples' },
  };
}
