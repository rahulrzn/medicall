# Medicall production readiness audit

**Verdict: hackathon demo ready with fictional data only.** Not ready for a real-patient pilot, a limited clinical rollout, or commercial scale. This is a deterministic browser receptionist, not a telephone service or clinical triage system. No public deployment, publishing, or database schema change was made for this audit.

## Fixed and verified

| Finding | Root cause and fix | Evidence |
| --- | --- | --- |
| Misleading microphone state and unreliable recovery | The UI said Listening immediately after calling `start()`. `frontend/src/voice/useBrowserSpeech.ts` now waits for audio events, distinguishes startup, capture, transcription and playback, and times out each active phase. It handles denied access, lack of input, unsupported/insecure contexts and browser service errors. Stop, reset, navigation and page exit release owned audio; stale callbacks are ignored. `frontend/src/voice/VoiceDemo.tsx` keeps dictated text editable and routes it through the same explicit Send and confirmation logic as typed text. | `qa/speech.spec.mjs`; controlled browser events, not a physical mic test. |
| Existing visit requests could trigger unrelated replies or collect a name | `frontend/src/voice/conversation.ts` identifies requests to move or cancel a saved visit before entering a booking flow or accepting the phrase as an alias. It directs callers to the staff schedule or an explicit demo callback without writing a record. | `tests/voice.test.mjs` |
| Expired staff slot stayed selected; staff overview could stay stale across tabs | `frontend/src/appointments.tsx` reloads slots rejected as expired and retains the form details. `frontend/src/App.tsx` refreshes staff records on navigation and window focus, keeps the last view with a warning on refresh failure, and ignores responses overtaken by local mutations. | `tests/data.test.mjs`, `qa/staff.spec.mjs`, and an isolated browser check of expired-slot recovery. |
| Incomplete HTTP guardrails | `server/http.mjs` rejects same-site cross-origin browser API traffic, closes oversized JSON requests, and reports a generic unhealthy result if SQLite cannot be read. `server/index.mjs` validates the exact HTTPS `PUBLIC_ORIGIN` before startup without echoing its value. | `tests/http.test.mjs` and Docker health check. |

## Verification and limits

- **Automated:** Baseline 25 Node and 9 Chromium tests passed before changes. Final 31 Node tests and 14 Chromium tests passed. The Chromium suite ran against the local Docker image with the real API and SQLite, except for controlled speech events. Scheduling checks cover IST, closed dates and elapsed slots, explicit confirmation, competing writes, rejected moves, cancellation, callbacks and rollback. The responsive smoke checks cover 375, 768 and 1440 CSS pixels.
- **Deployment and recovery:** Production and Docker builds passed. An isolated loopback container returned healthy before and after restart. A confirmed booking and callback created in the browser retained their IDs and state in a named volume after restart. This verifies local persistence, not backup restore, failover, or hosted TLS.
- **Security:** Tests cover session isolation, secure-cookie configuration, origin checks, request limits and privacy-safe errors. The source uses prepared SQL and narrow input allowlists; it does not send the full conversation to the app server. `npm audit` reported zero known advisories for the lockfile at audit time. A limited tracked-file scan found no obvious private-key/API-token patterns or tracked SQLite files. Neither check substitutes for a secrets history scan, image vulnerability scan, or independent security assessment.
- **Not verified:** Headless Chromium reported a secure loopback context, a recognition constructor, permission state `prompt`, and one listed input entry. That is not proof of microphone permission, hardware capture, transcription, or audible replies. Firefox/WebKit were not installed in the test harness. Tamil, real phone calls, assistive-technology use, physical mobile devices and load capacity were not tested.

## Remaining risks

| Severity | Launch gate or risk |
| --- | --- |
| **Critical** | Anonymous demo cookies are not staff identity or clinic tenancy. The same workspace exposes caller and staff operations. Before real data, require authenticated staff roles, tenant-scoped permissions, patient identity checks for self-service changes, auditable access and an approved privacy/security assessment. Limit disclosure of contact details by role. Do not use this demo for real patient records or clinical escalation. |
| **High** | Validate actual devices, target browsers, language accuracy and handoff with consenting test speakers; no live transfer, callbacks or notifications are delivered. Establish an approved shared clinic schedule, staffed fallback, clinic-defined services and visit-change rules. Add write preconditions for concurrent staff edits and durable idempotency/reconciliation for lost responses (retrying a callback can create a second entry). |
| **High** | Before hosted access, configure TLS/HSTS, the exact `PUBLIC_ORIGIN`, restricted backend access and API-wide throttling at the edge. Before healthcare use, establish encrypted storage/backups, tested restoring, incident response, redacted monitoring with alerts, and operator ownership. The read-only health probe and one-process SQLite demo do not establish production uptime or scale. |
| **Medium** | Expired workspaces are cleaned up opportunistically, not on a guaranteed schedule. Set deletion and backup-retention schedules, test deployment migrations/restores and define how to recover expired sessions. Decide whether staff may change started visits. Verify keyboard-only and screen-reader workflows, browser focus, and actual mobile touch/permissions. |
| **Low** | Broaden non-clinical phrasing and language coverage only after testing. Establish a performance baseline, dependency/image patch cadence and reproducible browser/device matrix. |

This is not a HIPAA or India's DPDP Act compliance assessment. Before processing patient data, assess applicable obligations with qualified reviewers, document data flows and vendor processing (including browser speech), and establish notice, retention/deletion, access controls, breach response and training.

## Physical microphone check

1. Open Voice Demo directly on loopback or HTTPS in a browser with microphone recognition. Use fictional content only. Allow microphone access and select the intended system input.
2. Click **Start microphone** and say “What are the clinic hours?” Confirm **Listening** only while capture is active. After transcription, verify the editable draft and that no question is sent until **Send**. Press Send and check the clinic’s listed reply.
3. Repeat with permission denied and then restored, with silence, and with the mic disconnected or unavailable. Check that each attempt exits and English text still works. Test **Stop audio**, **Start over**, and navigation during capture, and check that synthesis stops before capture begins.
4. Rehearse booking with a fictional alias and the documented demo phone; check the schedule contains no new booking until the reviewed details are explicitly confirmed. Repeat on the target hardware and browsers, and record which input, browser and language actually passed.
