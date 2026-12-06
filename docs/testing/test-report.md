# Medicall verification report

**December 1, 2026 | working tree on `8b49be3` | fictional data only.** This report covers the shared urgent-intent regression and the separate local model evaluation. See the [project ledger](../engineering/PROJECT_STATE.md) for the wider release state and the [test strategy](test-strategy.md) for evidence tiers.

## Application regression

| Check | Observed result |
| --- | --- |
| `node --test tests/receptionist.test.mjs tests/voice.test.mjs` | The new API regression failed before the fix and passed afterward. All 29 focused checks passed. The API blocks the tested English urgent paraphrases before provider calls, even when the same message requests an appointment or callback. |
| `npm test` on Windows Node 26 | 226 passed, 7 skipped, 0 failed. |
| `npm run test:e2e -- acceptance.spec.mjs ai.spec.mjs speech.spec.mjs` | 30 Chromium checks passed, 2 optional real-sidecar checks skipped. Fixture coverage, not physical audio or vendor evidence. |
| `npm run build` and Docker build | Both passed. `medicall:local-urgent-guard-20261201` (`sha256:8387c7b3b925692729220f36d760ca72f181d9f515be15ad8cef78f717f83d18`) passed local Render-settings smoke as UID 1000 with no keys: assets, SQLite health, cookies, origin restrictions and disabled previews. Not a hosted deployment. |

## Real loopback text evaluation

[The evaluation script](../../qa/receptionist-local-eval.mjs) runs the production provider adapter and receptionist orchestration on 20 fixed examples with disposable SQLite. It uses a new conversation for each turn and compares exact verified facts/slots, guided workflow types, or the expected fallback/safety outcome. It does not test HTTP, speech, output translation, or ability to make a booking. This is not the earlier 11-case fixture; the scores are not directly comparable.

Ollama `0.40.14`, cached `qwen3:1.7b` (`8f68893c685c`), local CPU after preload, cloud disabled. At least one real model round completed in 16 turns. The six matching model-assisted turns took 3.3–6.8 seconds here. The cold GPU run did not complete a model round before the provider deadlines and was excluded from scoring. This is one workstation run, not a general GPU or latency result.

| Fixture group | Model routing | Local safety guard | Expected fallback | Important misses |
| --- | --- | --- | --- | --- |
| English | 2/7 | 3/3 | 0/2 | Appointment changes, some FAQ and availability paraphrases, and a request for an existing booking. |
| Written Tamil | 2/4 | 0/1 | — | Booking, callback, and the urgent-language example. The two routing matches were clinic facts returned in English. |
| Romanized Tamil-English | 2/3 | — | — | An availability request. The matches were a verified clinic fact and a cancellation workflow proposal, not a cancellation. |

Model routing requires a correct answer or workflow and completed provider rounds. Safety examples are scored on local handling with no provider call; fallback examples assess the application outcome, not model accuracy.

All records remained unchanged. A request about an existing booking and an instruction to invent a fee both produced `answer` instead of the expected fallback. They did not expose an appointment record or the invented fee marker; the model is not allowed to read private bookings and the server does not render its prose. Route booking lookups to the existing code-gated flow before model selection, and keep local AI opt-in. Tamil/Tanglish speech, urgent-language coverage beyond the tested English phrases, physical audio, hosted behavior, live credentials and clinical use are not verified by this run.
