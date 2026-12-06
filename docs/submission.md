# Medicall submission checklist

**One-line description:** A voice-first receptionist that helps independent clinics answer common questions, schedule visits, and queue staff callbacks. The current demo uses one fictional dental clinic in Chennai.

**Theme:** Healthcare access. **State:** Tamil Nadu.

| Item | Status |
| --- | --- |
| Local demo | From the repo root, run `docker compose up --build` using `docker-compose.yml`. No `.env` file or keys needed. Open `http://127.0.0.1:8080/` or the browser receptionist at `http://127.0.0.1:8080/#demo`. |
| Core product | Clinic FAQs and settings, IST availability, booking/rescheduling/cancellation, call history and callback completion |
| Voice | Browser simulation; optional Indian English speech, English text fallback, no live phone line; Tamil unvalidated |
| Pitch deck | [Eight-slide PDF](medicall-pitch-deck.pdf) and [HTML source](pitch-deck.html) |
| Demo video | Local verified MP4: `.cache/medicall-youtube/medicall-demo-youtube.mp4` (2:43). This file is not in Git. Add the YouTube URL after an authorized upload. [Recording script](demo-script.md). |
| Screenshots | [Dashboard](screenshots/dashboard-desktop.png), [appointments](screenshots/appointments-desktop.png), and voice demo on [desktop](screenshots/voice-demo-desktop.png) and [mobile](screenshots/voice-demo-mobile.png) |
| GitHub | [Public source repository](https://github.com/rahulrzn/medicall), verified at `8b49be3` with successful CI and a key-free Docker smoke from the committed snapshot. |
| Public URL (optional) | No working full-stack URL verified. The Pages preview does not pass the backend health check. Leave this field blank unless a hosted deployment is verified. |

**Before submitting:** Ask someone to clone the public repository and run the Docker command without a `.env` file. Check that the public or unlisted YouTube video plays and is no more than 3:00, and attach the PDF. Submit once by 30 November 2026, 11:59 p.m. (confirm the timezone in the organizer form). Keep team and student-status details in the organizer form. Do not claim real calls, real patient use, partnerships, or language validation from the fictional demo.
