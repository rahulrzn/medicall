# Rollback Runbook

Rehearse with fictional data before any approved hosted change. An in-memory demo can roll back application code, but it cannot recover sessions or writes from an earlier process.

| Situation | Safe rollback target |
| --- | --- |
| Application or settings changed; schema is unchanged | The last verified image and matching settings, after confirming compatibility on a database copy. |
| A restored database became active and must be switched back | The preserved former working database. First preserve the newer database and reconcile any writes after the cutoff. |
| The schema advanced and the prior build cannot read it | A fresh restore from the verified pre-upgrade archive, with the prior compatible image and matching configuration. Never force a downgrade by changing `user_version`. |

1. **Pause writes and drain requests.** Record the incident time, active build and schema, last verified backup, and cutoff. Retain the failing or newer copy for investigation and reconciliation.
2. **Validate in isolation.** Check the chosen database and boot the matching build on a separate path. Verify health, sign-in, clinic ownership, test writes, affected appointments and callbacks, and receipt replay. Staff sessions can require a new sign-in after restart.
3. **Reconcile post-cutoff changes.** Document which accepted writes need to be carried forward or resolved by staff. Do not blindly replay them: an older snapshot may not contain their request receipts. Keep writes paused if reconciliation is incomplete.
4. **Switch only with approval.** Point the service to the verified path and matching configuration. Before restoring traffic, check health and the affected workflows, compare against the reconciliation record, and have the owner sign off. Keep both source databases and the verified archives intact.

The [local rehearsal](recovery.md#december-1-local-rehearsal) verified database-path rollback and a pre-upgrade v2 restore. A separate [release-image drill](../engineering/PROJECT_STATE.md#local-release-image-verification) verified the published baseline image could serve a restored v2 demo copy. Hosted rollback and rollback with the eventual pilot images and volume remain unverified.
