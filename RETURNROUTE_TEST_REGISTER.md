# ReturnRoute Test & QA Verification Register

Last Updated: 2026-12-05 (Stage 12–14 Final Verification)

## 1. Automated Test Suite (`tests/returnroute.test.js`)
Run command: `npm test` (`node --test tests/*.test.js`) — Final Stage 12–14 verification: **14/14 passing, 0 failing**.

| Test # | Test Name | Coverage Scope | Type |
|---|---|---|---|
| 1 | `matchTrips` corridor matching & overweight filtering | `src/domain/matching.js` | Unit |
| 2 | `assessCargo` Demo fallback (`simulateFailure: true`) + hazard detection | `src/ai/caimexAdapter.js` | Unit |
| 3 | `sanitizeRequestForViewer` hides `handoverNote` until `accepted` | `src/domain/safety.js` | Unit |
| 4 | `validatePhotoDataUrl` MIME prefix rejection | `src/domain/safety.js` | Unit |
| 5 | End-to-end API lifecycle (`/api/health`, `/api/demo/reset`, register/login, 401/400/409/403 guards, capacity reserve/release, schematic route) | `src/server.js` (mock `invokeApp`) | Integration (Local Store) |
| 6 | `createRateLimiter` 429 enforcement | `src/middleware/rateLimit.js` | Unit |
| 7 | Seeded demo journey & `/api/ai/prompt-info` secret omission | `src/server.js` | Integration (Local Store) |

### Automated Coverage Gaps Identified in Stage 00
- Supabase PostgREST adapter paths (`createTrip`, `createDeliveryRequest`, `updateDeliveryRequestStatus`, error fallback).
- Live/mocked HTTP calls for CAIMEX AI and Google Maps Distance Matrix.
- `AUTH_SECRET` missing/tampered/expired token verification.
- `POST /api/concerns` validation and persistence.
- Invalid status transitions (`delivered -> cancelled`, cross-operator status updates).
- `SEED_DEMO=false` production startup behavior.

## 2. Stage 00 Live Browser QA (`https://returnroute-seven.vercel.app/`)
- **Auditor:** `6297e233-0330-4baf-824d-be09b28cdb10` (Chromium webview)
- **Viewports Tested:** Desktop (`1280x720`) and Mobile (`390x844`)
- **Verified Working:** 4s splash auto-dismiss, Light/Dark theme toggle, `Reset Demo`, map zoom/pan/town/corridor filters, `Solar Kit`/`Produce`/`Docs` presets, `Test CAIMEX Error / Fallback State`, `Demo Sender (Chipo M.)` booking + `My Requests`, `Demo Operator (Tafadzwa M.)` status progression, `Inspect Exact System Prompt & Schema`, Presenter Access (`4545`).
- **Observed Live Failures:**
  - `GET /_vercel/insights/script.js` -> `404` on every load.
  - Desktop signed-in header collapses searchbox to `13.6px` and occludes `<h1>`/action pills.
  - Mobile sticky header (`230.4px`) occludes scrolled headings, tabs, and inputs.
  - Booking submit button stuck on `"Submitting..."` after first booking.
  - Broken `"Uploaded cargo"` image + `"Remove"` pill shown with no file selected.
  - Stale assessment/matches on preset switch; stale Operator `Open Trips` KPI (`6` vs `7`); invalid same-town `Harare -> Harare` form reset (`400`); duplicate map labels & panel clipping.
