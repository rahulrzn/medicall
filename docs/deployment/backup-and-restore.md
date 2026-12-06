# Backup and Restore Checklist

Use this for an approved environment with persistent SQLite storage. The public in-memory demo has no database file to back up. Do not use real records in the current synthetic preview.

1. **Inventory the recovery set.** Record the running image digest or build revision, schema version, absolute `DB_PATH`, volume, and timestamp. A configured staff workspace also needs the matching account and clinic directory files, kept under separate access controls. Staff audit files are not part of the SQLite archive. Keep recovery credentials out of the backup manifest and source control.
2. **Name the owner and set a recovery target.** Agree who runs the backup, how much data loss and downtime are acceptable, and when to rehearse. For an exact migration cutoff, pause writes and drain requests before taking the snapshot.
3. **Make and verify the archive.** Use the [local or Compose backup commands](recovery.md#run-locally), specifying the actual schema version. Record the UTC cutoff, integrity result, file size, and SHA-256. Keep a protected copy outside the app volume, verify that copy's checksum, and document who can restore it and when it expires.
4. **Test a restore before switching.** Restore into a fresh path, start the matching build against the working copy with traffic blocked, and check sign-in, clinic scope, records, slot conflicts, and retry receipts. Never start the app directly on the archive. If a check fails, preserve both copies and stop the cutover.
5. **Keep cutover and rollback separate.** Passing a restore check does not authorize switching databases. Follow the [rollback runbook](rollback.md) to preserve and reconcile writes and verify any approved cutover.
