# medicall browser acceptance

Run from the repository root after starting a disposable medicall demo server. The suite uses the root project's `@playwright/test` and locally cached Chromium. It does not install software or launch the server.

```sh
npm run test:e2e
```

Set `MEDICALL_BASE_URL` to target another demo server. The default is `http://127.0.0.1:8080`. Pass `-- --list` to check test discovery without contacting the app.

- Voice fallback: check privacy disclosures and ask for clinic hours.
- Booking: find an opening from `/api/availability`, book it via Voice Demo in IST, then check Dashboard, Appointments, and Call History.
- Staff escalation: request a callback via Voice Demo, complete it through Callbacks, and verify the same record changes status.
- Safety: run the synthetic urgent-symptom example and verify the assistant stops without booking or making a callback request.
- Browser speech: mock recognition to check the `en-IN` language setting and that a recognized question is not sent automatically. This does not validate physical microphones or recognition quality.
- Staff scheduling: book, reschedule and cancel a visit, checking that availability changes after each action.
- Responsive smoke checks: exercise all six navigation items and check Voice Demo controls at 375, 768, and 1440 CSS pixels.

Only the browser UI creates or updates records. API reads reuse its session cookie to source slots and verify persistence. Names are synthetic and the only phone number entered is `0000000042`. Runs can leave demo records behind. Failure traces and screenshots are written to `qa/test-results/`.

## Submission screenshots

After the tests pass, keep the local server running and capture the seeded dashboard, appointments, and desktop and mobile voice screens:

```sh
node qa/screenshots.mjs
```

Capture accepts only a loopback `MEDICALL_BASE_URL` and uses a fresh demo browser session. It writes PNGs to `docs/screenshots/` without uploading them.
