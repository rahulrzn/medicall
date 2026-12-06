# SQLite Backup and Recovery

Use this runbook on disposable synthetic Medicall data. The tool uses the built-in `node:sqlite` backup API and the repository's Node.js 24.13+ runtime; it needs no npm install, app server, credentials, or network. It does not switch the running application's database.

## Run Locally

Run from the repository root. Substitute the exact synthetic source path and choose new output filenames under an existing, private directory. The CLI does not infer the source from `DB_PATH`.

```sh
node scripts/db-recovery.mjs backup ./recovery-drill/source.sqlite ./recovery-drill/backup-001.sqlite
node scripts/db-recovery.mjs check ./recovery-drill/backup-001.sqlite
node scripts/db-recovery.mjs restore ./recovery-drill/backup-001.sqlite ./recovery-drill/restored-001.sqlite
node scripts/db-recovery.mjs check ./recovery-drill/restored-001.sqlite
```

- `backup` takes a transactionally consistent SQLite snapshot, including committed data in WAL. Do not copy the main file of a running database with file-copy commands. The source is opened read-only; SQLite may still need access to its WAL/SHM bookkeeping.
- `check` runs SQLite integrity and foreign-key checks and verifies `user_version` and required Medicall tables. The default is v2, which includes `request_receipts`. Append `--version 3` to each command for a v3 clinic-workspace database or snapshot. Use `--version 1` only for a known pre-upgrade v1 file. The tool does not migrate, repair, or relabel databases.
- `restore` verifies the backup and creates another standalone, verified SQLite file. Neither it nor `backup` replaces existing paths or proceeds around existing destination `-wal`, `-shm`, or `-journal` files. Output is staged in the destination's parent and published with a hard link only after validation; use a local filesystem that supports hard links. Do not point an app at an output path while the command is running.
- Success is exit code `0` with one JSON summary (`operation`, `version`, and `integrity`). On nonzero exit, stop and investigate; if interrupted, do not use partial files in `.medicall-recovery-*` staging directories. Keep verified archives on separate protected storage, not just alongside the source. Restrict filesystem access; the CLI does not encrypt or rotate backups.

## Run With Docker Compose

On a **disposable synthetic** Compose project, the following PowerShell commands reuse the existing service's local image and data mount. They use a one-off container with no network, no image pull, and no app startup. The production image does not include `scripts/`, so the command mounts the script read-only. Confirm the source matches the service's configured `DB_PATH` (image default shown). Use fresh backup and restore filenames on every drill.

```powershell
$services = @(docker compose ps --all --quiet medicall)
if ($LASTEXITCODE -ne 0 -or $services.Count -ne 1) { throw 'Select one synthetic Medicall service first.' }
$service = $services[0]
$image = docker inspect --format '{{.Image}}' $service
if ($LASTEXITCODE -ne 0 -or -not $image) { throw 'Could not resolve the existing local image.' }
$scriptPath = (Resolve-Path -LiteralPath 'scripts/db-recovery.mjs').Path
$scriptMount = 'type=bind,source={0},target=/app/db-recovery.mjs,readonly' -f $scriptPath

function Invoke-MedicallRecovery {
  docker run --rm --pull never --network none --volumes-from $service `
    --mount $scriptMount $image node /app/db-recovery.mjs @args
  if ($LASTEXITCODE -ne 0) { throw 'SQLite recovery command failed.' }
}

Invoke-MedicallRecovery backup /app/data/medicall.sqlite /app/data/backup-001.sqlite
Invoke-MedicallRecovery check /app/data/backup-001.sqlite
Invoke-MedicallRecovery restore /app/data/backup-001.sqlite /app/data/restored-001.sqlite
Invoke-MedicallRecovery check /app/data/restored-001.sqlite
```

For v3, append `--version 3` to each `Invoke-MedicallRecovery` command. These outputs share the demo volume. A volume loss would remove all three files; export the verified archive to a separate protected location before counting it as a recovery copy. Leave the original file and volume intact.

## Cutoff, Verification, and Rollback

1. **Set the cutoff.** An online backup is a consistent snapshot, not a live replica or a guarantee that every write before the command exited is included. For an exact cutover or pre-migration snapshot, stop accepting writes, drain in-flight actions, and take and check the final backup while writes remain paused. Record the cutoff (UTC), build/schema version, file size, checksum, and check result. Reconcile any transactions and receipts after the cutoff before replaying requests; the restored database cannot deduplicate a request whose receipt was not in the snapshot.
2. **Restore matching clinic configuration.** For configured clinics, retain protected copies of the files referenced by `MEDICALL_STAFF_ACCOUNTS_FILE` and `MEDICALL_STAFF_CLINICS_FILE` separately; the SQLite archive does not contain those files. Use the matching synthetic configuration for the rehearsal. Preserve the workspace keys, doctor IDs in the profile, and appointment durations so restored records resolve to the same doctors.
3. **Verify the new file.** Run `check` and rehearse with the matching application build on a disposable copy, with `DB_PATH` pointing to that copy and with no live traffic. Compare known synthetic appointment, callback and call outcomes. For configured clinics, also compare generated doctor IDs and availability, including that booked times remain unavailable and another clinic or the demo cannot see those records. In the original clinic workspace or a still-valid demo session, resubmit the synthetic booking and callback with their original request IDs and identical payloads; verify the original receipts and no extra records. Demo session expiry is unchanged by restore. Use only the restored working file for app verification, not the archive.
4. **Switch only after verification and approval.** Configure `DB_PATH` to the new verified path (for Compose, set it in the service's environment at the approved cutover) and verify the health response and core workflows before opening writes. Keep the former database and archive unchanged. To roll back to an older schema, use a verified **pre-upgrade snapshot** and the matching application build. Never change `user_version` to force a downgrade. Starting the v2 app with a v1 copy migrates it; v1 does not contain v2 receipts. If writes reached the new database, preserve that copy and reconcile them before any switch back.

Run `node --test tests/backup.test.mjs` for the automated disposable drill. It tests committed WAL data with an open writer, overwrite refusal, rejected invalid databases and references, and non-migrating v1 copies. The v3 configured-clinic regression provisions two fictional clinics through the store, backs up and restores with the CLI, and verifies doctor IDs, schedules, and booking/callback receipt replay with the same request IDs reused across both clinics and the demo. This does not replace validation on the operator's target volume and matching runtime.

See the separate [backup and restore checklist](backup-and-restore.md) and [rollback runbook](rollback.md) for operator sign-off and cutover decisions.

## December 1 Local Rehearsal

- Ran all eight backup tests in offline Linux Docker. Separately ran the working-tree entrypoint on top of `8b49be3` as UID 1000 on Node 24.22.3, with a disposable Docker volume and no published ports. The staff API test exercised the internal loopback proxy hop, not a hosted TLS edge.
- A key-free v2 demo wrote a fictional callback. Only a restored copy was migrated to v3, and two configured fictional clinics remained isolated from each other and from the demo. After restoring the v3 snapshot into a separate working file, the original booking and completed callback were visible, the booked slot was unavailable, and retrying both original requests returned the existing receipts without adding records. Staff signed in again after restart. Staff call history was empty in this fixture; the drill did not establish recovery of populated staff call history.
- Switched back to the preserved v3 source, verified a post-cutoff write remained only in the newer copy, and booted a separate pre-upgrade v2 copy in demo mode with the original callback intact. No schema was downgraded in place. The original v2 database and both archives kept their checksums. The v3 cutoff was `2026-11-30T19:45:30.070Z`; the disposable archive was 90,112 bytes (SHA-256 `40b053cf577ba97c785712ece6f12795475d5d18acfeb532c1753a86a54641d4`).
- The exercise took about 7.4 seconds for the tiny local fixture. It is not a recovery-time objective. The volume was disposable; no off-host copy, live cutover, hosted restore, or older application image rollback was tested.
