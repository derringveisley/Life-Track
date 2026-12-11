# Life Track

A Home Screen web app for **Goals · Traits · Tasks · Gets**. Works offline, keeps data on
your phone, records everything to your own Google Sheet, and syncs with your Google Calendar
through a small Apps Script that lives in that sheet.

- `SPEC.md`: every behavior, as agreed
- `SETUP.md`: how to install (start here)
- `apps-script/Code.gs`: paste into your sheet's Apps Script
- `js/core.js`: all the rules (periods, repeats, reviews, progress)
- `tests/`: `npm test` (logic + sheet script); `node tests/e2e.mjs` (browser, needs a server on :8765)
