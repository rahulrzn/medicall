# medicall browser acceptance

Run from the repository root after starting a disposable medicall demo server. The suite uses the root project's `@playwright/test` and locally cached Chromium. It does not install software or launch the server.

```sh
npm run test:e2e
```

Set `MEDICALL_BASE_URL` to target another demo server. The default is `http://127.0.0.1:8080`. Pass `-- --list` to check test discovery without contacting the app.

- Voice fallback: check privacy disclosures and ask for clinic hours.
- AI preview: loopback fixtures use the built frontend, real HTTP and SQLite, controlled browser speech events, and mocked OpenAI/Ollama transports. Tests verify provider-specific disclosures, prompt boundaries, fresh opt-in after stale consent, and guided mode when disclosure is invalid. They do not contact providers or test audio hardware. Run `npm run build` first.
- Booking: find an opening from `/api/availability`, book it via Voice Demo in IST, then check Dashboard, Appointments, and Call History.
- Manage booking: use a private same-browser code, review a new time, drop the first confirmation response after the real server commits, retry it, and cancel through a second review. Verify the saved status in Appointments and capture desktop and mobile dialog screenshots.
- Staff escalation: request a callback via Voice Demo, complete it through Callbacks, and verify the same record changes status.
- Safety: run the synthetic urgent-symptom example and verify the assistant stops without booking or making a callback request.
- Browser speech: controlled browser events exercise capture and playback states, recovery, unsupported/insecure origin, and cleanup. Recognized speech creates only an editable draft until Send. This does not validate physical microphones, browser speech services, or recognition quality.
- Local speech: synthetic audio runs through Chromium's real AudioWorklet. The standard checks use injected server responses to verify WAV framing, recovery, explicit Send, and read-aloud cancellation without a browser voice fallback. Set `MEDICALL_LOCAL_SPEECH_SMOKE_URL` to a running loopback sidecar to test real inference and eSpeak read-aloud in Chromium; see [local speech setup](../docs/ai/local-speech.md). Playback uses a muted element and the audio is synthetic; physical microphones and speakers are not verified.
- Staff scheduling: book, reschedule and cancel a visit, checking that availability changes after each action. A second tab verifies the staff queue refreshes after a callback is saved.
- Responsive smoke checks: exercise all six navigation items and check Voice Demo controls at 375, 768, and 1440 CSS pixels.

Demo acceptance writes go through the browser UI. API reads reuse its session cookie to source slots and verify persistence. Names and phones are synthetic. Runs can leave demo records behind. Failure traces and screenshots are written to `qa/test-results/` by default.

The staff HTTPS check additionally opens a disposable SQLite database and loopback TLS proxy, seeds a synthetic visit, and moves it in the store while staff have its cancellation dialog open. It verifies the stale action is rejected, the refreshed action works, and Clinic Settings shows the operator-configured scope. Run `npm run build` and set `MEDICALL_STAFF_TEST_OPENSSL` to the installed OpenSSL executable to run this check; it otherwise skips. Desktop and mobile settings screenshots are saved in that run's artifacts.

## Submission screenshots

After the tests pass, keep the local server running and capture the seeded dashboard, appointments, and desktop and mobile voice screens:

```sh
node qa/screenshots.mjs
```

Capture accepts only a loopback `MEDICALL_BASE_URL` and uses a fresh demo browser session. It writes PNGs to `docs/screenshots/` without uploading them.
