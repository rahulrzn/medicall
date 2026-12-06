# Deployment and telephony notes

Start with the [deployment guide](deployment/deployment-guide.md) and [release readiness checklist](deployment/production-checklist.md) to separate local, hosted demo, and clinical checks.

## Verified local target

The Docker image builds the React app, serves it with Node as a non-root user, and keeps SQLite in a persistent named volume. Local Compose starts on `127.0.0.1:8080`. It is not a public URL. No external host, telephony account, paid resources, repository publication, or video upload was provisioned for this build.

## Render free demo

[`render.yaml`](../render.yaml) describes one **Free Docker Web Service**, not a Static Site. The Dockerfile installs locked npm dependencies and runs `npm run build` (TypeScript and Vite); its start command is `node server/index.mjs`. The same process serves the React app and `/api` on one origin, so there is no frontend API URL or CORS allowlist to configure. SQLite initializes its demo schema at startup; no separate migration job, database service or `.env` is required.

**Temporary, fictional data only.** [Render Free](https://render.com/docs/free) sleeps after inactivity and does not support persistent disks. The Blueprint uses in-memory SQLite: bookings, callbacks and sessions reset on restart, redeploy or sleep. Local `docker compose up --build` still uses the persistent named volume. Do not use either demo for real patient records, actual clinic staff access or live calls.

### First deployment

1. Review and publish the intended prototype commit to `main` in the public `rahulrzn/medicall` repository. It must include `docker-compose.yml`, `.env.example`, the app source and the new Blueprint and workflow. Do not include local databases, logs, recordings, or keys. In GitHub **Actions → Medicall CI**, wait for the intended commit's `verify` job to pass before creating the Render service.
2. Open the [Render Dashboard](https://dashboard.render.com), select **New → Blueprint**, and **Connect** `rahulrzn/medicall` through GitHub. Grant Render access to that repository if it isn't listed. Select `main` and root `render.yaml`, and use `medicall-demo` as the Blueprint name.
3. Confirm the plan shows **one Free Web Service**, no database or disk, and no secret prompts. Select **Deploy Blueprint**. The Dockerfile supplies the build and start commands. The health check is `GET /api/health`.
4. In the service's **Settings**, confirm **Auto-Deploy → After CI Checks Pass**. The [GitHub workflow](../.github/workflows/ci.yml) checks PRs and pushes to `main`: `npm ci`, build/type-check, Node tests, Chromium acceptance, Docker build and a hosted-mode smoke test. There is no deployment token. Render checks GitHub for subsequent `main` commits. [Blueprint config sync](https://render.com/docs/infrastructure-as-code#disabling-automatic-sync) is separate; disable it if you want to apply infrastructure changes only after a manual review.
5. Copy the HTTPS service URL from Render. After it wakes, open `/`, then `/#demo`, in a fresh browser. Check that `/api/health` returns `{"status":"ok"}`. Use the text receptionist to book a fictional appointment and confirm that it appears in **Appointments**. Then try the microphone if your browser and device support it. Submit the link only after the public checks pass.

The HTTP smoke check creates an isolated fictional session and verifies the app, Secure cookie, origin restrictions and disabled previews. Run it after the service is awake, substituting the actual Render URL:

```sh
node scripts/smoke-render.mjs https://YOUR-SERVICE.onrender.com
```

### Environment settings

| Variable | Render demo value |
| --- | --- |
| `HOST` | `0.0.0.0` (Blueprint) |
| `PORT` | `10000` (Blueprint) |
| `DB_PATH` | `:memory:` (Blueprint) |
| `MEDICALL_AI_MODE` | `off` (Blueprint); the existing guided receptionist does not use a model |
| `RENDER`, `RENDER_EXTERNAL_URL` | Set automatically by Render; do not enter manually |
| `PUBLIC_ORIGIN` | Leave unset for the default Render URL. For a custom domain, set its exact HTTPS origin without a trailing slash and use that domain for the demo. Only one browser origin is accepted. |
| `MEDICALL_STAFF_ACCOUNTS_FILE`, `MEDICALL_STAFF_CLINICS_FILE`, provider settings and keys | Leave unset. The separate authenticated staff and AI previews remain loopback-only. The public front desk is a per-browser fictional workspace. |

HTTPS allows microphone permission requests, but browser support, device permission and browser-vendor recognition services still determine whether speech works. Text and guided prompts work without a microphone, OpenAI, Ollama or a phone service. Do not claim Tamil speech, local inference, or telephone calls from this deployment. Public reachability, live CI and physical audio must be checked separately. The app's peer-based session throttle can be shared by visitors behind a proxy; it is not a production abuse control.

### Other Docker hosts

On an approved host with durable storage, mount a writable directory for `DB_PATH`, bind `HOST=0.0.0.0` on the assigned `PORT`, and set `PUBLIC_ORIGIN` to the exact external HTTPS origin. The proxy must not cache API responses. Durable storage alone does not make this prototype fit for real records; clinical operation needs formal privacy and security review, strict authenticated access, retention and incident handling, and tested human fallback.

See [local monitoring and staff activity](deployment/monitoring.md) for the health probe and redacted event format, and [SQLite recovery](deployment/recovery.md) to rehearse on a disposable synthetic copy before approving a cutover.

For a separately operated fictional preview with a colocated HTTPS reverse proxy, see [trusted proxy setup](deployment/trusted-proxy.md). Do not enable it on the Render Blueprint or on a backend listening on `0.0.0.0`.

## Why browser voice for the MVP

Browser speech avoids provider credentials, phone provisioning and billing, while preserving the same booking and handoff flow. The browser's [recognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) and [synthesis](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesis) are optional and must not be assumed available on every device. Recognition can involve a browser-operated remote service. Text and quick prompts remain available without speech permissions.

For real calls, one candidate path is a provider number with [bidirectional Voice Media Streams](https://www.twilio.com/docs/voice/twiml/stream) and a secure WebSocket service to bridge speech and the scheduling tools. Human fallback is a callback request only; direct transfers and outbound dialing remain out of scope. Verify inbound number provisioning and caller/calling rules against the provider's [India voice guidelines](https://www.twilio.com/en-us/guidelines/in/voice) before choosing that route; the demo does not assume a domestic inbound number is available. The provider's [India voice pricing](https://www.twilio.com/en-us/voice/pricing/in), number fees and any streaming charges need approval before provisioning.

For Tamil and Indian English, compare exact language, model, region and feature combinations in [Cloud Speech-to-Text](https://docs.cloud.google.com/speech-to-text/docs/speech-to-text-supported-languages) and [Text-to-Speech](https://docs.cloud.google.com/text-to-speech/docs/list-voices-and-types). A listed language is not proof of cross-talk, phone-audio, or code-switching quality. Validate those with consenting speakers and scripted calls. Budget for both [recognition](https://cloud.google.com/speech-to-text/pricing) and [synthesis](https://cloud.google.com/text-to-speech/pricing) separately from telephony. None of these accounts or dependencies is required by the MVP.
