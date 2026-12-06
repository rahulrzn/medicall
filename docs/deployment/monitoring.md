# Local monitoring and staff activity

This runbook covers the local fictional prototype. Nothing here configures an external collector, alerts, a reverse proxy, or production audit retention.

## Local health check

From the project root with the demo running:

```powershell
docker compose ps
Invoke-RestMethod http://127.0.0.1:8080/api/health
docker compose logs --since 10m medicall
```

Expect HTTP `200` and `{"status":"ok"}` from `/api/health`. A datastore probe failure or an unhealthy configured staff audit file gives `503` and `{"status":"unavailable"}` without identifying the cause. Also open `/` and ensure the Medicall UI loads. A healthy probe does not prove that writes, mic input, model inference or a clinic's workflow is operating.

## Opt-in staff preview events

The normal staff-disabled Docker demo does not emit staff activity. When an operator enables the fictional staff preview, the Node entrypoint emits bounded JSON lines to standard output by default. If collecting from stdout, select only lines with the known `event` values; startup messages are plain text. The event schema is the same with either destination:

```json
{"event":"medicall.staff_activity","timestamp":"2026-11-30T04:00:00.000Z","action":"appointment.reschedule","outcome":"success","status":200,"role":"staff","actorTag":"af2d81a7fc213bf8ef72bbd0","clinicTag":"18cdbaaed3226908a0a0b4c6"}
```

- Actions: `auth.sign_in`, `auth.sign_out`, `workspace.read`, `calls.read`, `appointment.create`, `appointment.update` (unresolved or failed update), `appointment.reschedule`, `appointment.cancel`, `callback.create`, `callback.complete`. Demo traffic, staff session probes and slot reads are not logged.
- `denied` covers HTTP `401` and `403`; a sign-in `401` does not distinguish throttling, invalid credentials or an unknown account. `rejected` covers validation, missing and conflicting records. `error`, `aborted` and `throttled` are distinct from successful responses. The `499` value is an internal event marker for a disconnected request, not a client-facing response. A successful write response includes idempotent replays; do not use the event count as a count of new database records.
- Only a verified staff identity may add `role`, `actorTag` and `clinicTag`. Tags are derived with a random server-start key. No raw usernames, clinic identifiers, tokens, patient data, request URLs, or bodies are forwarded. Access logs from a proxy or external tool are separate and must be configured independently.
- Each process emits up to 100 unverified and 1,200 verified lines per minute, plus one `medicall.staff_activity_limited` event per exhausted category. This only caps logging; it does not rate-limit staff routes. Logging never determines whether an authorized action succeeds. Stdout collectors can drop data. Medicall does not store these events in SQLite or include them in SQLite backups.

### Optional staff audit file

Set `MEDICALL_STAFF_AUDIT_FILE` only with the fictional staff preview enabled. Use a dedicated absolute path outside the repository and the public build directory, on a local filesystem with POSIX owner-only permissions. The directory must already exist and be private and writable by the service. Native Windows refuses file mode; leave the variable unset there to keep stdout logging. With file mode enabled, Medicall appends and syncs each event to NDJSON (one JSON object per line) instead of stdout. Use one Node process as the sole writer; do not share the file across workers or replicas. Startup refuses unsafe or unrelated files or files too close to the **64 MiB** cap to fit another event.

When Medicall detects a write failure, capacity limit, or an unexpectedly replaced or resized file, `/api/health` reports a generic `503` and failed writes produce a generic warning. Staff requests keep their normal authorization, validation and action results. A missing audit event or a `503` from the health endpoint does not mean a staff action failed or was rolled back.

Watch file size and free disk space and plan an archive before the cap. Medicall does not rotate, trim or delete the file. To archive it, stop the sole writer, move the file to protected storage, address any storage fault, then restart with a fresh dedicated audit file. Do not move, replace or truncate the active file while Medicall is running. After restart, check health and verify that a new synthetic event appears in the new file.

File writes are not atomic with database changes. Events can be missing, and the file is not tamper-evident. Use it only for synthetic previews, not as a clinical audit log.

### Local audit-failure drill

On December 1, 2026, the Node entrypoint ran offline as a non-root Docker user against a disposable fictional clinic. After the harness deliberately changed the size of the disposable audit file, the health endpoint returned generic `503`s. An unauthorized staff read still returned `401`; an authenticated callback still committed to SQLite. Restarting with a fresh private log restored `200` health and redacted audit events. The saved callback was still present, and retrying its request did not create a duplicate.

The harness emitted one local degradation event after two consecutive `503`s and one recovery event after two consecutive `200`s. These messages carried only the event type, status and count. They did not page an operator. For a hosted drill, also exercise timeouts, verify delivery and acknowledgment through an owned notification channel, and record how quickly the incident was detected and cleared. Do not inject audit-file faults into a live service.

## Before hosted use

- Assign an on-call owner and test a health-failure notification, repeated server errors, saturation events, denied-sign-in spikes, and low disk space with disposable data. Use aggregate counts in alerts and keep payloads and tags out of messages. When using the optional [same-host proxy mode](trusted-proxy.md), monitor the HTTPS app as well as direct readiness and test edge throttles separately.
- On an outage, verify the image, volume, writable DB path, service health and last verified backup. Do not keep resubmitting writes when a response was lost. Follow [recovery](recovery.md) on a fresh verified copy and reconcile against the write cutoff.
- Restrict and rotate collector storage, and apply a retention schedule to any separate audit archives. An approved clinical pilot needs documented retention, durable and tamper-evident access auditing, recovery objectives, alerts reviewed in the actual environment, and an incident response drill. The local events do not meet those requirements by themselves.
