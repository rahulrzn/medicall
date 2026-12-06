# AI provider setup

Medicall starts in guided mode (`MEDICALL_AI_MODE=off`). No model, vendor account, or API key is required. The optional AI preview is for fictional examples only. Run Node bound to `127.0.0.1` or `::1`, leave `PUBLIC_ORIGIN` unset, and do not expose the preview through a proxy or tunnel. The default Docker demo stays guided.

**Consent and data sent:** The server publishes an ID for its current provider disclosure; the browser sends that ID only on opted-in AI turns. A server restart invalidates the ID, even if the provider is unchanged. Medicall rejects a stale turn before calling the provider, answers in guided mode when possible, and asks for fresh opt-in after showing the current disclosure. Providers may receive fictional clinic information and tool results as well as the permitted user prompts. This is a demo safeguard, not an authorization or consent audit system for real patient records. Use a remote account only for an approved fictional test.

## Self-hosted Ollama

Start an operator-controlled Ollama server with an already installed local tool-capable model. Match `OLLAMA_MODEL` to its installed tag; `qwen3:1.7b` is the initial smoke candidate, not a language-quality recommendation. Do not select a cloud model or use a service that forwards the loopback traffic outside the host. Copy `.env.example` to an ignored `.env` and set:

```dotenv
MEDICALL_AI_MODE=synthetic_preview
MEDICALL_AI_PROVIDER=ollama
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_MODEL=qwen3:1.7b
```

Leave `OLLAMA_BEARER_TOKEN` empty for local HTTP. A remote operator-controlled endpoint requires HTTPS and `OLLAMA_BEARER_TOKEN`; the app then sends only canonical fictional examples. Local loopback Ollama can receive free-form fictional opening prompts after opt-in. Active workflow fields and confirmations do not go to the model. There is no implicit OpenAI fallback and no OpenAI key is needed.

Build with `npm run build` and start with `node --env-file=.env server/index.mjs`. In `/#demo`, opt in and ask about clinic hours. The tool result comes from the seeded directory. If the model is unavailable, the guided flow can still answer; a visible FAQ answer alone is not proof inference ran. Check the model server's local diagnostic status without logging prompts or keys. This is turn-based text, not a streaming voice or telephony service.

### Local tool evaluation

Loopback Ollama uses typed tools for published facts and staff help. The server checks the requested topic or workflow against an allowlist, retrieves facts and availability itself, and never displays raw model prose. Workflow tools do not book or send anything. If the model does not use a valid tool, the browser can continue with the key-free guided flow. Remote Ollama and OpenAI keep their existing tool schemas and canonical-example policy.

On December 1, 2026, an 11-case fictional English text fixture matched 6 of 11 expected results with the original tools and 9 of 11 with the integrated typed tools. This used cached `qwen3:1.7b` (digest prefix `8f68893c685c`) on loopback Ollama 0.40.14, with cloud features disabled and a disposable in-memory SQLite workspace. The model selected valid tools for address, fees, combined address/hours, and a request to speak to staff. Availability matched SQLite. It did not select a tool for the booking and callback phrases in this run; guided mode covers both. Neither model run changed any records. The implemented profile took about 6.2 seconds for the cold hours turn and 0.5–1.7 seconds for successful warm model turns in this fixture. This sample does not verify production accuracy, concurrent latency, live OpenAI, Tamil, or physical audio.

Run the separate 20-case text diagnostic with a trusted loopback Ollama instance started with cloud features disabled. Set `OLLAMA_BASE_URL` to its bare `http://127.0.0.1:<port>` origin and `OLLAMA_MODEL` to an installed local tag, then run `node qa/receptionist-local-eval.mjs`. It uses in-memory fictional data and prints case IDs and outcomes, not model replies. Case mismatches are reported even when the diagnostic completes; do not interpret an exit code of zero as all cases passing. See the [verification report](../testing/test-report.md#real-loopback-text-evaluation) for the measured English, written Tamil and Romanized Tamil-English results.

## Optional OpenAI

The guided receptionist runs without credentials. For an approved paid synthetic test only, use an ignored `.env` based on `.env.example`, set `MEDICALL_AI_MODE=synthetic_preview`, and enter a server-side `OPENAI_API_KEY` and an explicit `OPENAI_MODEL` with Responses function-calling support. Build with `npm run build` and run `node --env-file=.env server/index.mjs` on `127.0.0.1`. Do not expose this process through a proxy or tunnel. `PUBLIC_ORIGIN` and non-loopback binds are rejected in this mode, so the default Docker demo remains guided. Construction makes no requests; never put the key in frontend code, source control, or logs.

Open `/#demo` and opt in to **Try AI on the example prompts**. Start with “What are the clinic hours?” The server sends only canonical fictional prompts from an exact allowlist. Free-form input falls back to the guided flow; it does not go to OpenAI even if the browser sent it to the Medicall endpoint. Active appointment and callback fields, confirmations and local safety responses are not AI turns. The server projects clinic directory facts or SQLite slots into replies and ignores model-generated prose. A workflow proposal only opens the guided review; it does not write a record. Limits are one active turn per workspace, four process-wide, eight turns per workspace per minute, 30 per process per minute, three provider rounds per turn, and a ten-second overall deadline.

## OpenAI request and replay

`generate({ instructions, input, tools, signal })` takes a string or an array of Responses input items. Supply server-defined tools in the flat Responses function format (`type: 'function'`, `name`, `description`, `parameters`, and `strict` as needed), not Chat Completions definitions or hosted tools. The adapter makes one non-streaming `POST` to `https://api.openai.com/v1/responses`, refuses redirects, and does not retry. It sends `store: false`, disables parallel tool calls, and requests `reasoning.encrypted_content` for stateless replay. See the [Responses API reference](https://developers.openai.com/api/reference/resources/responses/methods/create) and [function-calling guide](https://developers.openai.com/api/docs/guides/function-calling).

The result is the complete `output` array in order, not flattened text or the provider response envelope. Treat model content and function calls as untrusted data. Only the orchestrator can authorize an allowlisted action, parse and validate its arguments, and run it against the current session. For a follow-up, append the output items (including any reasoning items) and a `function_call_output` with the matching `call_id` to the prior input; send the instructions and tools again. Do not log or expose the transcript, opaque reasoning, or request metadata.

## OpenAI limits and trade-offs

- Each call requests at most 2,048 output tokens (including reasoning tokens) and accepts at most a 256 KiB response body. The deadline covers headers and body: 10 seconds by default, configurable through `timeoutMs` from 1 to 30,000 ms. Failures, incomplete responses, cancellation, and timeouts do not return partial output or upstream error details.
- A hosted model adds external latency, variability, and usage charges. The output cap is not a cap on input, total conversation spend, or the number of tool rounds. Bound transcript size and tool rounds in the caller. Cancelling locally does not guarantee provider work or billing stops.
- `store: false` opts out of storing the response for later API retrieval; it is not Zero Data Retention. See OpenAI's [API data controls](https://developers.openai.com/api/docs/guides/your-data). Use fictional demo data only, never real patient information. This adapter does not establish clinical or privacy compliance.

## Verification

Run `node --test tests/ollama-provider.test.mjs tests/openai-provider.test.mjs tests/receptionist-config.test.mjs tests/receptionist.test.mjs`. The provider tests control the transport and do not establish live vendor access. `qa/ai.spec.mjs` checks browser disclosure and opt-in for all three configurations, also without live vendor calls. Live local Ollama requires a running model server; microphone input and Indian-language quality are separate tests.

Run `node --test tests/openai-provider.test.mjs`. The suite injects a `fetchImpl` returning standard Fetch `Response` objects, uses synthetic fixtures, and does not call OpenAI. The wire contract was checked against official OpenAI documentation, not a live account. After explicit approval, use a bounded synthetic smoke test to confirm that the configured project can access the selected model, that it supports this tool schema and stateless replay, and that latency and usage fit the demo. Model access, real responses, rate limits, and cost have not been verified.
