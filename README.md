# medicall

**The bridge between patient and doctor.** A voice-first front desk for independent clinics. The hackathon MVP uses Marina Dental Studio, a fictional single-clinic workspace in Chennai, Tamil Nadu. Use synthetic information only. This is not a medical service.

## Run the demo

With Docker and Compose running:

```sh
docker compose up --build
```

Open [the local dashboard](http://127.0.0.1:8080/) or go directly to [Voice Demo](http://127.0.0.1:8080/#demo). No accounts or API keys are needed. Compose publishes only on loopback. The first visit creates an isolated demo workspace and seeds appointments, calls, callbacks, two dentists, and six clinic FAQs. SQLite uses a named volume; `docker compose down` stops the app without deleting it. A private browser window starts another demo workspace.

1. Open **Voice Demo** and ask about hours or choose **Book a demo appointment**. Use text or the quick prompts if the microphone is unavailable.
2. Pick a dentist, upcoming date, and offered time (IST). Use **Demo Kavya** and **0000000042**, then review and confirm. It will only confirm after saving the appointment.
3. Open **Dashboard**, **Appointments**, and **Call History** to see the booking and its outcome. Staff can also book, reschedule with the same dentist, or cancel from **Appointments**.
4. Return to Voice Demo, choose **Request staff callback**, and confirm a fictional caller. Open **Callbacks** to mark it complete. Nobody is actually called or transferred.

## Architecture

React, TypeScript, and Vite build the staff dashboard and browser receptionist. One Node.js process serves the production assets and same-origin JSON API. SQLite stores demo workspaces. The browser's deterministic conversation engine calls narrow API actions; it never generates slot availability. The API validates dates, demo aliases and the non-dialable `0000000000`–`0000000099` range. It accepts future slots up to 30 calendar days ahead in `Asia/Kolkata`. The database guards slot alignment and simultaneous bookings. Voice bookings and callbacks commit with their outcome records in one transaction.

Each browser has an expiring seven-day workspace. An HttpOnly, SameSite cookie gives access only to that workspace; the server stores its digest. A synthetic workspace lets a visitor see caller and staff views together. This is not staff identity management or multi-clinic production tenancy. With a configured HTTPS origin, the cookie is also Secure. Expired records are cleared on service start or creation of another workspace. See [API notes](docs/api.md) for endpoints and [deployment notes](docs/deployment.md) for limits and hosting options.

## Voice and privacy

- **Browser simulation only.** The assistant discloses that it is automated, uses clinic facts, asks for confirmation before writes, and can queue fictional staff callbacks. There is no inbound number, live transfer, real notification, or hosted AI provider.
- **Optional Indian English speech.** Push-to-talk requests `en-IN` recognition; spoken replies prefer an Indian English voice if installed. Permission, voices, and recognition quality depend on the browser and device. Tamil understanding and speech are not validated. Guided controls and English text are the reliable fallback.
- **No transcript or recording is sent to medicall.** Submitted demo aliases and phones, appointment data, callback reason codes, and generated call outcomes are stored. Your browser or its vendor may process audio if you turn on recognition; never provide real names, numbers, or health details.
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

## Submission materials

- [Submission checklist](docs/submission.md)
- [Pitch deck PDF](docs/medicall-pitch-deck.pdf) and [editable HTML source](docs/pitch-deck.html)
- [2:45 video demo script](docs/demo-script.md)
- [Staff dashboard screenshot](docs/screenshots/dashboard-desktop.png)
