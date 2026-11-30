# Demo API

The built UI and API share an origin. Start with `POST /api/session` using `Content-Type: application/json` and body `{}`. It issues an HttpOnly cookie for a newly seeded browser workspace or reuses an active one. Send that cookie with every request except health. The API does not permit cross-origin browser calls; it is not for use with real patient data.

| Method and path | Parameters or JSON body | Response |
| --- | --- | --- |
| `GET /api/health` | None; no session required | `200 { status }` |
| `POST /api/session` | `{}` | `200 { demo: true }` |
| `GET /api/overview` | None | `200 { clinic, doctors, appointments, calls, callbacks }` |
| `GET /api/availability` | Query: `doctorId`, `date` (`YYYY-MM-DD`) | `200 { doctorId, date, slots }`; times are `HH:mm` in IST |
| `POST /api/appointments` | `{ doctorId, date, time, patientName, phone }` | `201 { appointment }` |
| `PATCH /api/appointments/:id` | `{ date, time }` to move with the same dentist; `{ status: "cancelled" }` to cancel | `200 { appointment }` |
| `POST /api/callbacks` | `{ callerName, phone, reason }`; `reason`: `appointment`, `staff`, or `other` | `201 { callback }` |
| `PATCH /api/callbacks/:id` | `{ status: "completed" }` | `200 { callback }` |
| `POST /api/calls` | `{ intent, durationSeconds, faqId? }`; intent: `faq`, `availability`, `safety`, `other`, `booking`, `callback`, or `staff` | `201 { call }`; standalone logs cannot report successful bookings or callbacks |

Voice-mode `POST /api/appointments` and `POST /api/callbacks` also send `source: "voice"` and the elapsed `durationSeconds`. Each successful operation commits its call log atomically. Call summaries and outcomes are derived by the server, not accepted as arbitrary text. `faqId` references an FAQ from the overview directory.

Errors return `{ error, code }`. Typical responses are `400` (invalid input), `401` (start or reload the workspace), `403` (foreign browser origin), `404` (unknown record), and `409` (occupied slot or conflicting state). On a conflict, refresh availability rather than retrying the same slot. `413`, `415`, and `429` report request-size, request-type, and workspace-creation limits, respectively.
