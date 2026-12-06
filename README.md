# medicall

**The bridge between patient and doctor.** A voice-first front desk for independent clinics. The hackathon MVP uses Marina Dental Studio, a fictional single-clinic workspace in Chennai, Tamil Nadu. Use synthetic information only. This is not a medical service.

## Run the demo

With Docker and Compose running, start the demo from the repository root. You do not need to create a `.env` file or set API keys. The `docker-compose.yml` file publishes the dashboard on port `8080`; `.env.example` documents optional settings for running outside Docker.

```sh
docker compose up --build
```

Open [the local dashboard](http://127.0.0.1:8080/) or go directly to [Voice Demo](http://127.0.0.1:8080/#demo). No accounts or API keys are needed. Compose publishes only on loopback. The first visit creates an isolated demo workspace and seeds appointments, calls, callbacks, two dentists, and six clinic FAQs. SQLite uses a named volume; `docker compose down` stops the app without deleting it. A private browser window starts another demo workspace.

1. Open **Voice Demo** and ask about hours or choose **Book a demo appointment**. Use text or the quick prompts if the microphone is unavailable.
2. Pick a dentist, upcoming date, and offered time (IST). Use **Demo Kavya** and **0000000042**, then review and confirm. It will only confirm after saving the appointment.
3. Open **Dashboard**, **Appointments**, and **Call History** to see the booking and its outcome. Staff can also book, reschedule with the same dentist, or cancel from **Appointments**.
4. Return to Voice Demo, choose **Request staff callback**, and confirm a fictional caller. Open **Callbacks** to mark it complete. Nobody is actually called or transferred.

To change a booking you made in Voice Demo, save the booking code shown below the conversation. Open **Manage demo booking** in the same browser, enter the code, and review then confirm a new time or cancellation. Codes are available for new receptionist bookings only and expire with the demo workspace. This proves possession of a fictional booking code, not patient identity.

## Architecture

React, TypeScript, and Vite build the staff dashboard and browser receptionist. One Node.js process serves the production assets and same-origin JSON API. SQLite stores demo workspaces. The browser's deterministic conversation engine calls narrow API actions; it never generates slot availability. The API validates dates, demo aliases and the non-dialable `0000000000`–`0000000099` range. It accepts future slots up to 30 calendar days ahead in `Asia/Kolkata`. The database guards slot alignment and simultaneous bookings. Voice bookings and callbacks commit with their outcome records in one transaction.

Each browser has an expiring seven-day workspace. An HttpOnly, SameSite cookie gives access only to that workspace; the server stores its digest. A synthetic workspace lets a visitor see caller and staff views together. This is not staff identity management or multi-clinic production tenancy. With a configured HTTPS origin, the cookie is also Secure. Expired records are cleared on service start or creation of another workspace. See [API notes](docs/api.md) for endpoints and [deployment notes](docs/deployment.md) for limits and hosting options.

The separate [staff preview](docs/security/staff-setup.md) requires an explicitly configured account and HTTPS. It uses a separate, initially empty workspace for fictional records and can use a clinic-specific directory and schedule. It is off by default and is not needed to review the hackathon demo.

## Voice and privacy

- **Browser simulation only.** The assistant discloses that it is automated, uses clinic facts, asks for confirmation before writes, and can queue fictional staff callbacks. There is no inbound number, live transfer, or real notification. No AI provider is needed for the demo.
- **Optional Indian English speech.** Start the microphone for one message. The app waits for the browser to report audio capture, then adds the recognized words to the text box. Review them and press **Send**; speech never submits or confirms a request on its own. Spoken replies prefer an Indian English voice if installed. Tamil understanding and speech are not validated.
- **Microphone troubleshooting.** Open the demo directly on `localhost`, `127.0.0.1`, or HTTPS. If blocked, allow microphone access in the site's browser permissions and check your operating system's privacy and input settings. Connect or select an input device if unavailable. Press **Stop audio** to interrupt and try again, or use English text and the guided prompts if recognition is unavailable.
- **Guided mode sends no conversation text or recordings to Medicall.** Submitted demo aliases and phones, appointment data, callback reason codes, and generated call outcomes are stored. Your browser or its vendor may process audio if you turn on recognition; never provide real names, numbers, or health details.
- **Optional local English voice.** A separately started sidecar transcribes fictional recordings with Faster-Whisper and can read replies aloud with eSpeak NG on the same computer. Opt in in Voice Demo, review the draft before sending, and enable read-aloud separately. This batch preview is off by default and unavailable in the hosted demo. See [local speech setup](docs/ai/local-speech.md).
- **Optional synthetic AI preview.** Select local or self-hosted Ollama, or keep OpenAI as an optional provider. User opt-in is required; only approved fictional examples go to OpenAI or remote Ollama. The server answers using clinic facts and availability. The model never writes records, and a failed provider does not trigger a paid fallback. See the [provider setup guide](docs/ai/provider-setup.md).
- The receptionist does not diagnose, prescribe, or offer treatment. Obvious simulated emergency language stops the conversation and directs the caller to local emergency services, not to a callback. This rule-based safeguard is not clinical triage and does not detect every emergency.

## Run without Docker and verify

Use Node.js 24.13 or newer and npm:

```sh
npm ci
npm run build
npm start
```

In a second terminal, with the demo still running:

```sh
npm test
npx playwright install chromium
npm run test:e2e
```

`npm test` covers scheduling, overlapping/concurrent writes, browser workspace isolation, persistence, REST behavior, and the receptionist's state transitions. The [browser checks](qa/README.md) exercise the core staff and receptionist flows. To capture the seeded UI or re-export the deck after installing Chromium, run `node qa/screenshots.mjs` or `node scripts/export-deck.mjs`.

See the [product audit](docs/production-audit.md) for the verified fixes, the physical-microphone checklist, and the gaps that prevent clinical use.
See [current project state](docs/engineering/PROJECT_STATE.md) and the [SQLite recovery runbook](docs/deployment/recovery.md) for the latest verification and operating limits.

## Deploy the hackathon demo

The [Render Blueprint](render.yaml) and [deployment guide](docs/deployment.md#render-free-demo) prepare one free Docker Web Service. No keys or `.env` are required. The hosted demo resets its fictional records when the service restarts; the local Compose volume is unchanged. GitHub Actions runs verification without a deploy token.

## Submission materials

- [Submission checklist](docs/submission.md)
- [Pitch deck PDF](docs/medicall-pitch-deck.pdf) and [editable HTML source](docs/pitch-deck.html)
- [2:45 video demo script](docs/demo-script.md)
- [Staff dashboard screenshot](docs/screenshots/dashboard-desktop.png)
