# Demo API

The built UI and API share an origin. Start with `POST /api/session` using `Content-Type: application/json` and body `{}`. It issues an HttpOnly cookie for a newly seeded browser workspace or reuses an active one. Send that cookie with every request except health. The API does not permit cross-origin browser calls; it is not for use with real patient data.

| Method and path | Parameters or JSON body | Response |
| --- | --- | --- |
| `GET /api/health` | None; no session required | `200 { status: "ok" }`; `503 { status: "unavailable" }` if SQLite or the configured staff audit file fails its check |
| `POST /api/session` | `{}` | `200 { demo: true }` |
| `GET /api/overview` | None | `200 { clinic, doctors, appointments, calls, callbacks }` |
| `GET /api/availability` | Query: `doctorId`, `date` (`YYYY-MM-DD`) | `200 { doctorId, date, slots }`; times are `HH:mm` in IST |
| `POST /api/appointments` | `{ doctorId, date, time, patientName, phone }` | `201 { appointment }` |
| `PATCH /api/appointments/:id` | `{ date, time }` to move with the same dentist; `{ status: "cancelled" }` to cancel | `200 { appointment }` |
| `POST /api/callbacks` | `{ callerName, phone, reason }`; `reason`: `appointment`, `staff`, or `other` | `201 { callback }` |
| `PATCH /api/callbacks/:id` | `{ status: "completed" }` | `200 { callback }` |
| `POST /api/calls` | `{ intent, durationSeconds, faqId? }`; intent: `faq`, `availability`, `safety`, `other`, `booking`, `callback`, or `staff` | `201 { call }`; standalone logs cannot report successful bookings or callbacks |

The appointment and callback creation routes in the table are for staff actions in the synthetic demo. They reject `source: "voice"`. The receptionist instead posts to `/api/receptionist/actions/propose` with `{ synthetic: true, conversationId, action, details }`. Use `book_appointment` or `create_callback` and the corresponding creation fields above. A proposal returns the normalized details for review without saving a record.

After explicit confirmation, post `{ synthetic: true, conversationId, proposalId, confirmed: true, durationSeconds? }` to `/api/receptionist/actions/confirm`. Use a UUID v4 for the conversation ID and the server's proposal ID. Confirmation saves the record and its call outcome together. Callback confirmation returns `{ receipt }`; booking confirmation returns `{ receipt, bookingCode }`. The code is shown separately from chat, and only its digest is stored. If the response is lost, retry the same confirmation before the review expires; otherwise check the dashboard before starting another request. To discard an unsubmitted review, post `{ synthetic: true, conversationId, proposalId }` to `/api/receptionist/actions/discard`. The review endpoints require a same-origin request. Call summaries and outcomes are derived by the server. `faqId` references an FAQ from the clinic directory.

Errors return `{ error, code }`. Typical responses are `400` (invalid input), `401` (start or reload the workspace), `403` (foreign browser origin), `404` (unknown record), and `409` (occupied slot or conflicting state). On a conflict, refresh availability rather than retrying the same slot. `413`, `415`, and `429` report request-size, request-type, and workspace-creation limits, respectively.

## Manage a Demo Booking

Send same-origin `POST` requests under `/api/receptionist/bookings/` with `synthetic: true` and the original booking browser's demo cookie. Send the case-insensitive 32-character hex code in the JSON body only, not in a URL, chat message, or log. The code is issued only for new confirmed receptionist bookings. Nothing here grants access to clinic records or verifies a real patient.

If the initial booking response is lost and the confirmation review expires or the server restarts, the saved appointment can still be managed from the demo staff schedule, but its code cannot be recovered.

| Path | Additional fields | Response |
| --- | --- | --- |
| `lookup` | `{ code }` | `{ appointment }` |
| `propose` | `{ code, conversationId, change }`, where `change` is `{ kind: "move", date, time }` or `{ kind: "cancel" }` | `{ review: { conversationId, proposalId, before, after } }` |
| `confirm` | `{ conversationId, proposalId, confirmed: true }` | `{ appointment }` |
| `discard` | `{ conversationId, proposalId }` | `{ discarded }` |

`appointment`, `before` and `after` contain only `{ doctorId, date, time, status }`. A move keeps the same doctor and uses the IST schedule. Unsubmitted reviews expire after two minutes and do not survive a restart. Confirmation rechecks the current record and slot in the write transaction. A retry of a committed confirmation in the same demo session returns the original committed result, not the latest appointment state; use `lookup` for the current state. Changes do not create new call outcomes. Public creation routes reject `demo-booking-` and `demo-change-` request IDs.

## Optional Local Speech

With the [local speech preview](ai/local-speech.md#enable-local-transcription-in-voice-demo) enabled, `GET /api/clinic` can include `localSpeechPreview: { consentId, playback?: true }`. Both speech POSTs require the demo cookie, an exact literal loopback origin, and the current `X-Medicall-Speech-Consent` header. `POST /api/speech/local` accepts one bounded 16 kHz mono PCM16 WAV and returns an English transcript. `POST /api/speech/local/playback` accepts a JSON object with only `text` (nonblank, up to 500 Unicode code points) and returns no-store English `audio/wav` only when local synthesis is configured. Playback allows one in-flight request and eight attempts per minute per Node process. Its budget is separate from transcription, though the sidecar serves one request at a time. These endpoints do not write conversation data and are unavailable in the hosted demo.

## Optional Staff Preview API

The [staff preview](security/staff-setup.md) is a separate authenticated realm at `/api/staff`, disabled by default. `POST /login` accepts `{ username, password }` and `GET /session` returns the current `{ staff }` identity; login returns the same identity and a secure cookie. `POST /logout` accepts `{}`. Paths in this paragraph are relative to `/api/staff`.

`GET /overview` returns only the signed-in clinic's schedule and callback records without call history. `GET /calls` returns `{ calls }` to `admin` only. `/availability`, `/appointments`, and `/callbacks` use the corresponding read, creation, and update shapes above. Staff operations derive clinic scope from the authenticated account, not request fields. The public demo and staff credentials are not interchangeable.

An operator can configure the clinic profile, doctors, hours and FAQs shown in staff overview. Use the exact doctor `id` returned by the signed-in overview, not the operator's config key. A configured doctor from a different workspace is not a valid doctor for availability or booking, including in the public demo. Old visits remain visible when clinic hours change; new slots follow the current schedule and cannot overlap old bookings.

For staff appointment moves and cancellations, also send `expected: { date, time, status }` from the appointment the user reviewed. Missing or invalid expected state returns `400 invalid_expected`. If another action has changed it, `409 appointment_changed` leaves the appointment untouched. Reload the schedule and review the current appointment before trying again.
