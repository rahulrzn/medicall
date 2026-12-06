# Deployment Guide

Medicall serves the React build and JSON API from one Node service. The public release path is a fictional demo, not an authenticated clinic deployment. Do not push, create cloud resources, or go live without approval of the specific release.

## Local Docker demo

From a clean checkout with no `.env` file or API keys, run:

```sh
docker compose up --build
curl --fail http://127.0.0.1:8080/api/health
```

Open the app at `http://127.0.0.1:8080/` and the receptionist at `http://127.0.0.1:8080/#demo`. Confirm that guided input works without a microphone or model. Compose binds only to loopback and uses a named SQLite volume. Preserve the volume during normal stops and updates. See [backup and restore](backup-and-restore.md) before moving or migrating it.

## Optional public Render demo

1. Select the intended `main` commit and confirm Medicall CI's `verify` job passed for that exact SHA. Do not treat CI on a different commit as release evidence.
2. Once authorized, use the [Render setup steps](../deployment.md#first-deployment) and the tracked `render.yaml`. Confirm one Docker web service, health path `/api/health`, and auto-deploy after CI checks pass. Do not add a paid resource or grant broader repository access than needed.
3. Keep the [Blueprint settings](../deployment.md#environment-settings): `HOST=0.0.0.0`, `PORT=10000`, `DB_PATH=:memory:`, and `MEDICALL_AI_MODE=off`. No API keys are needed. Leave staff accounts, the trusted proxy token, and local speech configuration unset. The service uses its assigned HTTPS origin by default; configure `PUBLIC_ORIGIN` only if needed for the exact custom HTTPS origin.
4. Before sharing a link, verify the deployed SHA, then follow the [public demo checks](production-checklist.md#public-demo). The in-memory demo intentionally loses sessions and records after process replacement. Browser voice is device-dependent; text remains available. Do not claim a working physical microphone, model provider, or phone line based on an HTTP smoke test.

The fictional staff preview is a [separate loopback configuration](../security/staff-setup.md#enable-a-local-preview). Do not enable it on the public demo. Use the [rollback runbook](rollback.md) for approved release recovery and the [monitoring runbook](monitoring.md) for health and alerts.
