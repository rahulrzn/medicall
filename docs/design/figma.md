# Medicall Clinic Workspace: Figma handoff

[Private Figma draft](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6) | 30 November 2026

This is an editable, static review draft, not a running app or a wired prototype. It uses only fictional clinic and patient examples. The existing Figma file and session were reused; no sharing changes, publications, or paid tool calls were made.

## Review links

| Workflow | Desktop (1440 px) | Mobile (390 px) |
| --- | --- | --- |
| Dashboard | [Dashboard](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-3) | [Dashboard](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=4-120) |
| Appointments | [Schedule and booking](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-172) | [Schedule and booking](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=4-245) |
| Call history | [Call log](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-327) | Not drawn |
| Callbacks | [Follow-up queue](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-444) | Not drawn |
| Clinic settings | [Read-only directory and policy](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-536) | Not drawn |
| Receptionist: text | [Text ready](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-695) | [Text ready](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=4-366) |
| Receptionist: voice | [Listening](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-829) | [Listening](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=4-468) |
| Receptionist: review | [Confirm booking](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-973) | [Confirm booking](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=4-581) |
| Receptionist: outcome | [Booking saved](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-1124) | [Booking saved](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=4-700) |

The draft uses three pages: Desktop, Mobile, and Foundations. The [foundation sheet](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=2-73) documents the palette and type; the file has 23 color, spacing, and radius variables, 12 text styles, and local [action](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=2-52), [status](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=2-65), [field](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=2-66), and [brand](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=2-68) components. Screens are native text, vector marks, Auto Layout frames, and component instances, not imported screenshots. Source Serif 4 and Inter substitute for Georgia and Segoe UI, which the MCP font inventory did not offer.

## What was compared

- **Visual references:** Inspected the repo's [dashboard desktop](../screenshots/dashboard-desktop.png), [appointments desktop](../screenshots/appointments-desktop.png), [Voice Demo desktop](../screenshots/voice-demo-desktop.png), and [Voice Demo mobile](../screenshots/voice-demo-mobile.png) screenshots. Compared masthead and nav, paper and green palette, ruled lists, two-column desktop views, and stacked mobile conversation and guide. The appointment reference shows no open slots; this draft shows a selected-slot example. The 375 px Voice Demo capture is a reference for the 390 px draft, not a pixel match.
- **Code references:** Read the [shell](../../frontend/src/App.tsx), [daybook views](../../frontend/src/pages.tsx), [appointments](../../frontend/src/appointments.tsx), [workspace CSS](../../frontend/src/styles.css), [Voice Demo](../../frontend/src/voice/VoiceDemo.tsx), [voice CSS](../../frontend/src/voice/voice-demo.css), and [browser speech hook](../../frontend/src/voice/useBrowserSpeech.ts). Callbacks, Call History, and Clinic Settings were compared to source, not to browser screenshots. Settings remain read-only; calls show outcome summaries, not stored transcripts.
- **Verification:** Figma MCP reported editable text and instances for all 15 screens. Visually inspected PNG renders of the [desktop daybook](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-2), [desktop receptionist](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=3-694), [mobile daybook](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=4-119), and [mobile receptionist](https://www.figma.com/design/8BRzZNTJOex8PTIljcMYf6?node-id=4-365). Checked overall alignment, wrapping, and the distinction between not yet booked and booked. No fresh browser capture, live data, speech run, keyboard test, or pixel diff. No frontend changes.

## December 1 browser follow-up

- Captured all six demo screens in Chromium at 1440, 375 and 320 CSS px. All 18 captures completed without horizontal overflow or uncaught page errors. Reviewed Dashboard, Appointments, Voice Demo, Call History, Callbacks and Clinic Settings across those sizes; new local captures are in `.cache/ui-review/resume-final/`.
- Compared the 1440 px Call History browser capture with the actual Figma frame. Both group caller, intent/outcome, status and time; the browser also shows duration and a callback queue link when present. Replaced internal labels with terms such as “Clinic question” and “Appointment booked,” then checked desktop and mobile captures. Widened the value column on mobile Clinic Settings so the fictional email fits at 375 px.
- Figma MCP reached its Starter plan call limit after the Call History render. Callbacks and Clinic Settings were reviewed in Chromium, not compared to new Figma renders. The draft and sharing settings were not changed. Screen-reader and mobile keyboard checks still need manual verification.

## Next refinements

1. **Receptionist handoff:** The listening frame's interim transcript is a proposal: `useBrowserSpeech` currently sets `interimResults = false`. Match the actual provider before adopting it, or show only listening status until a final result. Keep the typed fallback visible for denied or unsupported microphone access. Validate the review card with the main AI UI owner: no save without explicit confirmation, retain details on retry, and show Booked only after a successful server response.
2. **Booking and callbacks:** Add the existing reschedule and cancellation dialogs, no-slot and stale-slot states, a post-save schedule showing the new row, and callback completion failure/retry. Make status filtering, doctor selection, and the date picker visually distinguishable from plain fields; the draft displays only their default or selected values.
3. **Accessibility:** The sampled muted text on canvas, primary action text, and pending status on wash measure 6.19:1, 8.56:1, and 5.72:1 respectively. The inherited field outline is only 2.15:1 against paper and 1.82:1 against wash; strengthen it where needed to identify the control. Check focus visibility and return, screen-reader announcements, high zoom, and 320/375 px widths in the browser; board renders do not establish accessibility conformance.
4. **Mobile coverage:** Add compact callback and history layouts and a read-only directory/FAQ view in the existing Mobile page. Verify that staff can reach booking quickly from the stacked schedule and that the confirmation and recovery actions stay visible with the keyboard open.
