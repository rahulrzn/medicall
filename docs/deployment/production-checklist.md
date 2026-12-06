# Release Readiness Checklist

Complete these checks on the exact release candidate. Attach the revision or image ID, target, UTC time, check result, and owner. Mark untested or inapplicable checks explicitly; local evidence is not hosted evidence.

## Public demo

- [ ] The owner approves the release and confirms the intended public GitHub commit. No keys, environment files, local databases, recordings, or real patient data are included.
- [ ] GitHub Actions `verify` passed for that exact commit, including the production build, Node and Chromium tests, Docker build, and local Render-settings smoke. Record intentional skips.
- [ ] A fresh checkout starts with `docker compose up --build` without a `.env` file or secret key; `/` shows Medicall and `/api/health` returns JSON with `status: ok`. A fictional write survives container recreation with the named volume.
- [ ] The approved host serves that same commit over HTTPS. Run `node scripts/smoke-render.mjs` with the actual public HTTPS origin as its argument. Verify the same-origin frontend/API, Secure session cookie, cross-origin denial, and disabled AI and staff previews as documented.
- [ ] In a fresh browser session, book through `/#demo` using fictional details, confirm the appointment appears in **Appointments**, and use a separate browser profile to confirm it is isolated. Explain public data resets and test the text fallback. Advertise microphone support only to the extent separately verified.
- [ ] Check that the hosted session throttle does not reject expected demo traffic through the shared proxy. Assign an operator and document how they detect failure, where notifications go, and how they remove a broken optional link.

## Clinical pilot — not approved

- [ ] Verify real patient identity before exposing or changing any appointment; enforce clinic and role authorization on every staff and patient path and test denial across clinics.
- [ ] Approve data flows, consent, retention and deletion, provider processing, and incident procedures. Test durable audit delivery and its failure handling. Do not present demo audit output as sufficient for clinical use.
- [ ] On the intended host, verify TLS, trusted client attribution, API throttling, and monitored health. Test notification delivery and acknowledgment through an owned channel with a disposable failure target.
- [ ] Establish recovery targets. Verify a protected off-host archive, isolated restore, rollback compatibility, and reconciliation of writes after the cutoff against the exact images and volume intended for the pilot.
- [ ] Validate voice on approved devices with fictional samples, and test fallback and escalation. Document language limits and costs; live messaging, transfer, telephony and external AI are not implicitly cleared for use.
- [ ] Obtain security, privacy, and clinic-operator approval before using real records. Passing the public demo checks does not clear this gate.
