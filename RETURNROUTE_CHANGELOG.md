# ReturnRoute Engineering Changelog

## [Stage 12, 13 & 14] - 2026-12-05 — Final Verification, Browser/Mobile QA & Release Handover
### Stage 12 (Comprehensive Automated Test Suite)
- Expanded `tests/returnroute.test.js` to **14/14 passing** (`npm test`), adding invalid status transition (`delivered -> cancelled`), cross-operator isolation (`403`), and production `AUTH_SECRET` requirement checks.

### Stage 13 (Local Browser & Mobile QA Verification)
- Verified `http://localhost:3000/` and `http://localhost:3000/map` at `1280x720` and `390x844` via independent Browser QA (`d8d2d5af`):
  - Confirmed zero 404s, clean single SVG map labels, uncollapsed signed-in desktop header, non-occluding mobile header, hidden empty photo preview, preset match clearing, booking button reset, live Operator `Open Trips` KPI sync, safe trip form reset, client-side concern validation with `#concernTargetId`, and centered `.auth-single-col` layout.
  - Resolved Google Fonts CSP error in `src/server.js` (`fonts.googleapis.com` / `fonts.gstatic.com`) and added `overflow-x: hidden` on `html` in `public/styles.css` for mobile.

### Stage 14 (Production Release Readiness & Handover)
- Updated all 7 `RETURNROUTE_*.md` registers, verified `14/14` passing tests and clean JS syntax after final edits.
- External services remaining `BLOCKED_UNCONFIGURED` until production keys are supplied in Vercel/Supabase: `AUTH_SECRET` (must be set >= 16 chars in Vercel), `SUPABASE_*` + running `supabase/schema.sql` RPCs, `CAIMEX_*`, `GOOGLE_MAPS_API_KEY`, and payment/SMS/email gateways.

## [Stage 09, 10 & 11] - 2026-12-05 — Honest Ledger, In-App Notifications & Offline App Shell
### Stage 09 (Payments & Operator Earnings Ledger)
- Added `GET /api/operator/ledger` (`requireAuth`, operator-only `403` RBAC) in `src/server.js`, returning indicative completed/committed/pending totals and itemized entries alongside explicit `paymentGateway.status: 'BLOCKED_UNCONFIGURED'`.

### Stage 10 (Notifications & Realtime Status Updates)
- Added `GET /api/notifications` (`requireAuth`) in `src/server.js`, returning per-user scoped request status notifications and explicit `externalChannels: { email: false, sms: false }`.

### Stage 11 (Offline Resilience & Layout Polish)
- Added static app-shell Service Worker `public/sw.js` (caching static assets only, bypassing `/api/*`) and registered it with `online`/`offline` toast listeners in `public/app.js`.
- Fixed Account & Access desktop layout (`auth-single-col`, `max-width: 540px`) and updated password `minlength="8"` attributes in `public/index.html` & `public/styles.css`.

### Verification
- `npm test`: **13/13 passing**; `node --check` passed on `public/app.js` and `public/sw.js`.
- Independent QA Reviewer (`5796e083`) returned **VERDICT: PASS**.

## [Stage 07 & Stage 08] - 2026-12-05 — CAIMEX Auth Guard, Cargo Photo Pipeline & Scoped Concerns
### Stage 07 (CAIMEX AI Hardening & Cargo Photo Pipeline)
- Protected live CAIMEX `POST /api/assess` calls behind authentication (`401` when `CAIMEX_*` configured and unauthenticated) in `src/server.js`, while preserving Demo preview mode.
- Added `uploadCargoPhoto` in `src/data/store.js` (uploading validated JPEG/PNG/WebP buffers to private Supabase Storage `cargo-photos` bucket) and wired `photoDataUrl` validation + upload into `POST /api/requests` and `public/app.js`.

### Stage 08 (Safety, Disputes & Moderation Workflows)
- Added `Reference ID (Optional Trip or Request ID)` (`#concernTargetId`) to `#concern-form` in `public/index.html` and wired `targetId` submission in `public/app.js`.
- Added `getConcernsByReporter` in `src/data/store.js` and `GET /api/concerns` (`requireAuth`) in `src/server.js` scoped strictly to `req.user.id`.

### Verification
- `npm test`: **12/12 passing** (`tests/returnroute.test.js`); `node --check public/app.js`: exit 0.
- Independent QA Reviewer (`bfc906d6`) returned **VERDICT: PASS** (noting `CAIMEX_MODEL` in test env, already fixed and re-tested).

## [Stage 05 & Stage 06] - 2026-12-05 — Operator/Sender Workflows, Map Layout & `/map` Route
### Stage 05 (Operator & Sender End-to-End Workflows)
- Added `updateTripStatus` in `src/data/store.js` and `PATCH /api/trips/:id/status` (`open`/`closed`/`completed`) in `src/server.js` with operator ownership enforcement.
- Enabled sender delivery confirmation (POD) via `PATCH /api/requests/:id/status` (`status: 'delivered'` strictly when `in_transit`) and added `Confirm Delivery Received` button in `public/app.js`.
- Fixed Operator Dashboard `Open Trips` KPI live sync in `loadTrips()` and `loadOperatorRequests()`, and fixed `#operator-trip-form` reset to restore `Harare` -> `Bulawayo`, `Pickup Bakkie (Covered)`, and operator name.

### Stage 06 (Map Routing, Corridor Geometry & `/map` Experience)
- Hid duplicate `.map-pin-label` text overlays in `public/styles.css` (preserving interactive pins and `aria-label`s) and slimmed `.gmaps-left-drawer` / `.gmaps-right-card` to `280px` so corridor pins/labels have clear breathing room at `1280x720`.
- Added path-based view routing in `public/app.js` (`/map`, `/send`, `/sender`, `/operator`, `/safety`, `/auth`).

### Verification
- `npm test`: **11/11 passing**; `node --check public/app.js`: exit 0.
- Independent QA Reviewer (`c87c757f`) returned **VERDICT: PASS** (and flagged `/send` -> `'sender'` mapping, fixed).

## [Stage 03 & Stage 04] - 2026-12-05 — API Contracts, Async Resilience & Responsive Layout
### Stage 03 (API Contracts, Validation & Reliability)
- Added `normalizeZimbabweTown` and magic-byte image signature verification (JPEG/PNG/WebP) in `src/domain/safety.js`.
- Enforced supported Zimbabwe corridor town validation on `POST /api/trips` and `POST /api/requests`, added bounded `Idempotency-Key` deduplication, and routed `POST /api/assess` errors through `safeServerError` in `src/server.js`.

### Stage 04 (Frontend Async State, Layout & UX Defect Fixes)
- Fixed `[hidden] { display: none !important; }` in `public/styles.css` (resolving broken `"Uploaded cargo"` image preview when empty).
- Fixed desktop header search collapse (`min-width: 180px`, responsive `.brand-tag`), mobile sticky header occlusion (`position: static` below 900px), and repositioned `.toast-container` to avoid overlapping buttons/badges.
- Added `AbortController` 12s timeout to `apiFetch`, decoupled `initApp()` startup calls, added `loadTrips()` retry UI, static `#prohibited-list` fallback, and prompt transparency error fallback in `public/app.js` & `public/index.html`.
- Fixed booking submit button `"Submitting..."` lock (`finally` reset), preset switching clearing stale assessment/matches, `routeMetricsCache` fallback/race-condition guard, search empty-state copy + Clear Search, client-side concern validation, removed `x-demo-role` headers, and removed 404 `/_vercel/insights/script.js`.

### Verification
- `npm test`: **10/10 passing**; `node --check public/app.js`: exit 0.
- Independent QA Reviewer (`c584f93d`) verified changes and flagged 3 minor edge cases, all fixed and re-tested.

## [Stage 01 & Stage 02] - 2026-12-05 — Backend Security, Auth, Schema & Atomic Capacity
### Stage 01 (Backend Foundation, Auth & Security Hardening)
- Removed hardcoded `AUTH_SECRET` fallback in `src/auth/authService.js`; production now requires `AUTH_SECRET` (>= 16 chars), non-production uses ephemeral CSPRNG secret, and `RegisterSchema` enforces >= 8-char passwords.
- Documented `AUTH_SECRET` and `ALLOWED_ORIGINS` in `.env.example` and parsed them in `src/config.js`; `SEED_DEMO` now defaults to `false` when `NODE_ENV=production`.
- Added HTTP security headers (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `HSTS`) and restricted CORS in `src/server.js` + `vercel.json`; removed `x-demo-role` from allowed headers.
- Fixed `GET /api/maps/route` double rate-limit accounting, switched `rateLimit.js` to `req.ip` (`trust proxy = 1`) with bounded map pruning, and added `safeServerError` for 500 responses.

### Stage 02 (Database Schema, RLS, Ownership & Atomic Capacity)
- Aligned `supabase/schema.sql` FK columns (`trips.operator_id`, `delivery_requests.sender_id`, `concern_reports.reporter_id`) to `text references public.app_users(id)`, added `public_ref`/`indicative_estimate_usd` columns, and added 5 query indexes.
- Added PostgreSQL transactional RPCs `create_delivery_request_atomic` and `update_delivery_request_status_atomic` in `supabase/schema.sql` and wired `src/data/store.js` to them, including ownership ID inserts (`operator_id`, `sender_id`, `reporter_id`).
- Fixed `resetDemoStore` user-clearing bug and added read-only FS warning log in `src/data/store.js`.

### Verification
- Expanded `tests/returnroute.test.js` to **9/9 passing** (`npm test`, `2111.0705ms`).
- Independent QA & Security Reviewer (`fdcf7e48`) returned **VERDICT: PASS**.

## [Stage 00] - 2026-12-05 — Project Discovery & Full Audit
### Audited
- Completed full repository discovery across `api/index.js`, `src/*`, `public/*`, `supabase/*`, `tests/*`, `vercel.json`, and `.env.example`.
- Completed live browser QA on `https://returnroute-seven.vercel.app/` across desktop (`1280x720`) and mobile (`390x844`) viewports.
- Ran baseline `npm test` suite (`tests/returnroute.test.js`).

### Artifacts Created
- `RETURNROUTE_AGENT_ROSTER.md`
- `RETURNROUTE_IMPLEMENTATION_STATUS.md`
- `RETURNROUTE_TASK_BOARD.md`
- `RETURNROUTE_ARCHITECTURE.md`
- `RETURNROUTE_TEST_REGISTER.md`
- `RETURNROUTE_SECURITY_REGISTER.md`
- `RETURNROUTE_CHANGELOG.md`

### Notes
- Zero application code modified during Stage 00 per orchestration rules.
- Identified 20 prioritized defects (`DEF-001` through `DEF-020`) and 12 security findings (`SEC-001` through `SEC-012`) feeding Stages 01–14.
