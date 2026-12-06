# Staff preview setup

The staff preview is **off by default**. The public Docker demo still starts without credentials or a `.env` file. The preview isolates fictional records by clinic account; it is not authorized for real patient data. Staff can use a clinic-specific directory or the default fixture. Neither option shares the demo's seeded records, cookie, or receptionist.

## Enable a local preview

1. Build with `npm ci` and `npm run build`. Choose a disposable SQLite path via `DB_PATH` instead of pointing at any existing clinic database.
2. Place a JSON **array** containing the account objects below in an owner-readable file outside the repository. Set `MEDICALL_STAFF_ACCOUNTS_FILE` to that file's absolute path. No account or password is built in.
3. Set `HOST=127.0.0.1` (`::1` is also accepted) and `PUBLIC_ORIGIN` to the exact HTTPS origin, without a trailing slash. Run `npm start` behind a same-host HTTPS reverse proxy. Preserve the browser's `Origin`; never expose the plain HTTP Node listener or log credentials, cookies, request bodies, or record payloads at the proxy.
4. Open `/#staff` on the HTTPS origin. Do not sign in through the HTTP backend port. To disable the preview, unset `MEDICALL_STAFF_ACCOUNTS_FILE`, `MEDICALL_STAFF_CLINICS_FILE`, and `MEDICALL_STAFF_AUDIT_FILE`, then restart.

For an optional local audit file that survives restart, see [staff audit monitoring](../deployment/monitoring.md). The setup is still for fictional records only.

For independent login rate limits behind one trusted same-host proxy, see [trusted proxy setup](../deployment/trusted-proxy.md). The proxy credential does not grant staff access.

Enabling the preview adds an opt-in SQLite v3 workspace discriminator. Existing browser workspaces remain demo workspaces, and no demo records are promoted to a clinic. New configured clinic scopes start empty and survive restart and demo expiry. Account configuration changes take effect on restart; removing a login does not delete its clinic's records. Back up a v3 database with the explicit `--version 3` recovery flag, and do not relabel a database to downgrade it.

## Account configuration

Pass an array of up to 64 `{ username, role, workspaceKey, passwordHash }` objects from trusted server configuration. Usernames must be unique across workspaces. Both `username` and `workspaceKey` use `[a-z0-9][a-z0-9._-]{0,63}`; provide exactly one workspace key and a role of `staff` or `admin`. Invalid configuration fails at construction. The caller must separately verify that the configured workspace exists and authorize each operation within it, including for `admin`.

Provision `passwordHash` offline as `scrypt-v1$<salt>$<digest>`. Generate a fresh `randomBytes(16)` salt per account and derive a 32-byte digest from the exact UTF-8 password using Node `scrypt` with `{ N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }`. Encode both buffers as unpadded `base64url`. Use unique strong passwords of at most 256 UTF-8 bytes. Keep password input out of command-line arguments and keep passwords, hashes, and tokens out of logs and source control. See the [Node.js crypto reference](https://nodejs.org/docs/latest-v24.x/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback) and [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt).

## Optional clinic directory and hours

Set `MEDICALL_STAFF_CLINICS_FILE` to the absolute path of a separate UTF-8 JSON file outside the repository, then restart. Provide exactly one profile for every distinct account `workspaceKey`; extra, missing, or invalid profiles stop startup. If the file is unset, new staff workspaces use the demo directory but still keep separate records. The public browser demo and its AI never read staff profiles.

```json
{
  "north-clinic": {
    "clinic": {
      "name": "Example North Clinic",
      "address": "Fictional address in Tamil Nadu",
      "phone": "0000000098",
      "email": "desk@clinic.example",
      "schedule": [[], [], [], [], [["09:00", "17:00"]], [], []],
      "appointmentPolicy": "Use this workspace only for fictional visits.",
      "faqs": [{ "id": "location", "question": "Where are you?", "answer": "This address is fictional." }]
    },
    "doctors": [{
      "id": "dentist-one", "name": "Dr. Synthetic", "specialty": "Dentistry", "durationMinutes": 30,
      "schedule": [[], [], [], [], [["10:00", "13:00"], ["14:00", "16:00"]], [], []]
    }]
  }
}
```

- Each schedule starts on Sunday and ends on Saturday. Use `[]` for closed days, sorted non-overlapping `[start, end]` pairs in `HH:MM` IST, and `24:00` only as an end time. A doctor window must fit within one clinic window and contain at least one full visit. Appointment lengths are 5 to 240 whole minutes. This is a weekly schedule, with no date-specific holidays or leave overrides.
- Only use fictional names, addresses and text. Phone numbers must be from `0000000000` to `0000000099`; directory email domains must end in `.example`, `.test`, or `.invalid`. Nothing is sent to these contacts. The clinic settings are read-only in the browser.
- Keep each workspace key and doctor ID stable. Once registered, a doctor ID cannot change appointment length. Startup also rejects a directory change that would remove a doctor referenced by any existing visit, including a cancelled one. Use a new workspace key for a separate configured preview rather than repurposing an existing fixture workspace with visits. Keep the old account/configuration if you need to view those records.
- A restart applies new hours to new bookings without rewriting old visits. An existing booking that still fits the new hours blocks overlapping slots even when its start is no longer on the new grid. If a booked visit in the future no longer fits inside a doctor's hours, startup reports the count and rejects the entire directory update. Reconcile the visits through the existing staff workspace before trying again.
- Before replacing a working configuration, use the [backup and restore instructions](../deployment/recovery.md) with `--version 3` and test startup against a disposable restored copy on a separate loopback port. Keep the old configuration available; invalid directory settings fail startup rather than silently using the demo schedule. Preserve the directory file with the database backup. Run one service instance per staff-preview database; do not roll out mixed schedule versions on the same database.

## Access Rules

- Both `staff` and `admin` can read their own clinic's schedule and callback queue and manage its bookings and callbacks. Only `admin` can read protected call history; this preview does not ingest real calls.
- The clinic key comes from the server's account configuration. Browser requests cannot select another clinic in a URL, query, or request body. The public demo and receptionist cannot enter a clinic scope.
- The dedicated staff cookie is `HttpOnly`, `Secure`, `SameSite=Strict`, and scoped to `/api/staff`; it is revoked on logout. Staff APIs reject foreign origins and require the configured origin on mutations. There are no registration, password-reset, or clinical-patient lookup endpoints.

## Integration contract

- `await login({ username, password }, address)` returns `{ token, staff: { username, role, workspaceKey } }` or `null`. Pass a stable, canonical address key from the socket or a verified proxy, never an untrusted header. The key accepts 1–128 ASCII letters, digits, or `._:%-`, and is compared case-insensitively.
- Every admitted check counts, including successes and unknown users: up to **5 per username**, **8 per address**, and **30 total** in a shared fixed 60-second window that starts on the first admitted attempt after reset. At most two scrypt checks run concurrently; excess work is not queued. A denied check does not allocate a bucket or advance the counters. Rate limiting and invalid credentials both return `null`; do not reveal which condition applied.
- `get(token)` returns the staff identity or `null`. `logout(token)` revokes an active token and returns `true`, otherwise `false`. Sessions expire eight hours after issuance without renewal. A new successful login revokes the account's previous token. Only token digests are stored, with at most one session per account. Restarting clears sessions and throttles; they are not shared across replicas.
- HTTP integration keeps the token out of frontend storage and JSON responses. Only the configured staff identity selects a clinic capability; the anonymous demo cookie cannot authenticate a staff request. Sessions and attempt counters are in memory and are not suitable for a multi-replica service. The preview has [bounded activity logging](../deployment/monitoring.md), not a durable audit ledger. Configure edge controls and [retention](privacy-and-retention.md), review hosted TLS and recovery, and validate a real clinic directory and patient-verification flow before any clinical pilot.
