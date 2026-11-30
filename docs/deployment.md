# Deployment and telephony notes

## Verified local target

The Docker image builds the React app, serves it with Node as a non-root user, and keeps SQLite in a persistent named volume. Local Compose starts on `127.0.0.1:8080`. It is not a public URL. No external host, telephony account, paid resources, repository publication, or video upload was provisioned for this build.

## Hosted evaluator demo

Use an authorized, single-instance Docker host with a durable writable volume for the SQLite file and managed HTTPS. Keep access evaluator-only unless explicitly authorized to publish. Expose the HTTPS origin with the demo at `/#demo`. A reverse proxy must preserve the origin and must not cache API responses. Use provider-side request throttling or an access gate if sharing beyond a small reviewer group. Deploy only fictional data.

| Variable | Default | Hosted configuration |
| --- | --- | --- |
| `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | `0.0.0.0` inside the container |
| `PORT` | `8080` | The host's assigned internal port, if different |
| `DB_PATH` | `data/medicall.sqlite` (`/app/data/medicall.sqlite` in the image) | A file inside the mounted data volume, writable by the image's `node` user |
| `PUBLIC_ORIGIN` | Unset for local HTTP | Exact external `https://` origin without a trailing slash; validates browser Origin and sets Secure cookies |

After deployment, check the public health endpoint and use a fresh browser to verify that the demo can set a session cookie, book a fictional appointment, and display the appointment and call record. Do not list a live URL until these checks pass. A clinical deployment would need separate staff authentication, formal privacy and security review, audited access, retention and incident handling, and tested human escalation. Do not adopt this demo for real calls or records.

## Why browser voice for the MVP

Browser speech avoids provider credentials, phone provisioning and billing, while preserving the same booking and handoff flow. The browser's [recognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) and [synthesis](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesis) are optional and must not be assumed available on every device. Recognition can involve a browser-operated remote service. Text and quick prompts remain available without speech permissions.

For real calls, one candidate path is a provider number with [bidirectional Voice Media Streams](https://www.twilio.com/docs/voice/twiml/stream), a secure WebSocket service to bridge speech and the scheduling tools, and a human transfer or callback route. Verify inbound number provisioning and caller/calling rules against the provider's [India voice guidelines](https://www.twilio.com/en-us/guidelines/in/voice) before choosing that route; the demo does not assume a domestic inbound number is available. The provider's [India voice pricing](https://www.twilio.com/en-us/voice/pricing/in), number fees and any streaming charges need approval before provisioning.

For Tamil and Indian English, compare exact language, model, region and feature combinations in [Cloud Speech-to-Text](https://docs.cloud.google.com/speech-to-text/docs/speech-to-text-supported-languages) and [Text-to-Speech](https://docs.cloud.google.com/text-to-speech/docs/list-voices-and-types). A listed language is not proof of cross-talk, phone-audio, or code-switching quality. Validate those with consenting speakers and scripted calls. Budget for both [recognition](https://cloud.google.com/speech-to-text/pricing) and [synthesis](https://cloud.google.com/text-to-speech/pricing) separately from telephony. None of these accounts or dependencies is required by the MVP.
