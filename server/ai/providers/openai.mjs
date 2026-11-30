import { addAbortListener } from 'node:events';

const endpoint = 'https://api.openai.com/v1/responses';
const maxOutputTokens = 2048;
const maxResponseBytes = 256 * 1024;
const defaultTimeoutMs = 10_000;
const maxTimeoutMs = 30_000;

function nonblank(value) {
  return typeof value === 'string' && value.trim() !== '';
}

async function readOutput(response, signal) {
  if (!response.ok || signal.aborted) {
    void response.body?.cancel().catch(() => {});
    throw new Error();
  }
  if (!response.body) throw new Error();

  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const abortListener = addAbortListener(signal, cancel);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) throw new Error();
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    abortListener[Symbol.dispose]();
    reader.releaseLock();
  }

  const result = JSON.parse(text + decoder.decode());
  if (!Array.isArray(result?.output) || result.output.some((item) => !nonblank(item?.type))
    || (result.status !== undefined && result.status !== 'completed')
    || result.error != null || result.incomplete_details != null) throw new Error();
  return result.output;
}

export function createOpenAIProvider({ apiKey, model, fetchImpl = fetch, timeoutMs = defaultTimeoutMs } = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs) {
    throw new Error('Invalid AI provider timeout.');
  }
  const configured = nonblank(apiKey) && nonblank(model);

  async function request({ instructions, input, tools }, signal) {
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${apiKey.trim()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model.trim(), instructions, input, tools,
          store: false, stream: false, parallel_tool_calls: false,
          max_output_tokens: maxOutputTokens,
          include: ['reasoning.encrypted_content'],
        }),
        signal,
      });
      return await readOutput(response, signal);
    } catch {
      throw new Error('AI provider request failed.');
    }
  }

  return {
    async generate({ instructions, input, tools = [], signal } = {}) {
      if (!configured) throw new Error('AI provider is not configured.');
      if ((typeof input !== 'string' && !Array.isArray(input))
        || (instructions !== undefined && typeof instructions !== 'string')
        || !Array.isArray(tools) || tools.some((tool) => tool?.type !== 'function' || !nonblank(tool.name))
        || (signal !== undefined && !(signal instanceof AbortSignal))) {
        throw new Error('Invalid AI provider request.');
      }
      if (signal?.aborted) throw new Error('AI provider request cancelled.');

      const controller = new AbortController();
      let timer;
      let abortListener;
      const interrupted = new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('AI provider request timed out.')), timeoutMs);
        if (signal) abortListener = addAbortListener(signal, () => reject(new Error('AI provider request cancelled.')));
      });

      try {
        return await Promise.race([interrupted, request({ instructions, input, tools }, controller.signal)]);
      } finally {
        clearTimeout(timer);
        abortListener?.[Symbol.dispose]();
        controller.abort();
      }
    },
  };
}
