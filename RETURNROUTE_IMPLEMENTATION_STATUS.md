# ReturnRoute Implementation Status

Last Updated: 2026-12-05 (Stage 00 Audit Baseline)
Live Deployment Inspected: `https://returnroute-seven.vercel.app/`

## Classification Legend
- **LIVE**: Real end-to-end persistence/execution verified in code and live runtime.
- **SIMULATED**: Deterministic fallback/demo logic active when external credentials are absent, or client-only state.
- **INCOMPLETE**: Partially built; missing schema wiring, UI controls, validation, or edge-case handling.
- **BROKEN**: Implemented path fails, occludes UI, gets stuck, or violates security/data integrity.
- **PLANNED**: Required by Stage 01–14 roadmap; not yet implemented.

## Feature & Workflow Inventory

| Domain | Feature / Workflow | Current Status | Code / Live Evidence & Notes |
|---|---|---|---|
| **Core Platform** | Express + Vercel Serverless API (`api/index.js`, `src/server.js`) | **LIVE** | Local Express and Vercel `/api/(.*)` routing work; `GET /api/health` returns `200`. |
| **Core Platform** | Splash Screen & Theme Toggle (`public/app.js`, `public/styles.css`) | **LIVE** | 4s splash auto-dismisses; Light/Dark toggle works across desktop & mobile. |
| **Core Platform** | Async Startup & Error Recovery (`public/app.js`) | **INCOMPLETE** | Live site loaded `200`, but if `/api/health` or `/api/trips` fails, `#ftc-operator`, `#ftc-vehicle`, `#ai-mode-pill`, `#prompt-provider-status`, and `#prohibited-list` stay stuck in `"Loading..."`/empty states because `apiFetch` lacks `AbortController` timeout and `initApp()` aborts early. |
| **Core Platform** | Vercel Insights Script (`/_vercel/insights/script.js`) | **BROKEN** | Returns `404` (`net::ERR_ABORTED`) on every page load/reload on live deployment. |
| **Auth & Security** | Scrypt Password Hashing & Register/Login (`src/auth/authService.js`) | **INCOMPLETE** | Scrypt + timing-safe compare works, but `AUTH_SECRET` falls back to hardcoded string `'returnroute-dev-secret-change-in-prod'`, omitted from `.env.example`, and allows 6-char passwords. |
| **Auth & Security** | Presenter PIN `4545` & Demo Role Switcher (`public/app.js`) | **BROKEN** | Enforced solely in browser JS (`sessionStorage`), with unauthenticated `POST /api/demo/reset` enabled by default (`SEED_DEMO !== 'false'`). |
| **Auth & Security** | Rate Limiting & HTTP Security Headers (`src/middleware/rateLimit.js`, `src/server.js`) | **INCOMPLETE** | In-memory `Map` resets on cold starts, trusts raw `x-forwarded-for`, `GET /api/maps/route` double-counts `apiLimiter`, CORS is `*`, and no CSP/HSTS/`X-Frame-Options` headers exist. |
| **Database** | Dual-Mode Persistence (`src/data/store.js`, `supabase/schema.sql`) | **BROKEN** (Supabase) / **INCOMPLETE** (Local) | Supabase writes omit `operator_id`/`sender_id`/`reporter_id` and mismatch `uuid` FK vs `usr-...` text IDs; no atomic capacity reservation in Supabase; local JSON swallows write errors on read-only serverless FS. |
| **Explore & Maps** | Trip Feed & Corridor Filter (`GET /api/trips`, `public/app.js`) | **LIVE** (Seeded/Local) | Trip list, corridor chips, and town pins filter trips; search zero-results shows misleading `"No open trips listed yet."`. |
| **Explore & Maps** | Zimbabwe Corridor Map (`public/index.html`, `src/maps/googleMapsAdapter.js`) | **SIMULATED** | Schematic SVG map + fallback distance/ETA (`GOOGLE_MAPS_API_KEY` not configured on live). Duplicate town labels (pin buttons over SVG text) and panel clipping on `1280x720` & `390x844`; `routeMetricsCache` caches fallback errors for whole session; rapid clicks have race condition. |
| **Explore & Maps** | Dedicated `/map` Route | **PLANNED** | No `/map` route exists; map lives inside `#view-explore`. |
| **Cargo AI** | CAIMEX Cargo Assessment (`POST /api/assess`, `src/ai/caimexAdapter.js`) | **SIMULATED** | Live site runs in `Demo Mode (CAIMEX Unconfigured)` fallback; `POST /api/assess` is unauthenticated; `cargo-photos` bucket unused; photo validation checks data-URL prefix only. |
| **Cargo AI** | Prompt Transparency Panel (`GET /api/ai/prompt-info`) | **LIVE** | Returns exact system prompt & schema (`CAIMEX_API_KEY` never exposed); silently fails to `"Loading..."` if endpoint errors. |
| **Sender Flow** | Send an Item — Photo Preview (`public/index.html`, `public/app.js`) | **BROKEN** | Broken `"Uploaded cargo"` `<img>` + `"Remove"` pill visually render even with `No file chosen`. |
| **Sender Flow** | Send an Item — Presets & Repeat Booking (`public/app.js`) | **BROKEN** | Submit button gets permanently stuck on `"Submitting..."` after first booking; switching `Solar Kit`/`Produce`/`Docs` leaves stale assessment & matches visible. |
| **Sender Flow** | Delivery Requests, Handover Privacy & Status Transitions (`src/server.js`) | **LIVE** (Local) | `requested -> accepted -> in_transit -> delivered` works; `handoverNote` masked until `accepted`. Missing sender delivery confirmation/POD and quote expiry/versioning. |
| **Operator Flow** | Publish Trip & Dashboard KPIs (`POST /api/trips`, `public/app.js`) | **INCOMPLETE** | Trip creation works, but Operator Dashboard `Open Trips` KPI stays stale (`6` instead of `7`), form reset sets `Origin = Destination = Harare` (causing `400` on resubmit), and clears operator name. Missing vehicle registration/plates & earnings ledger. |
| **Safety & Help** | Prohibited Goods & Concern Reports (`POST /api/concerns`) | **INCOMPLETE** | `#prohibited-list` is empty if `/api/health` fails; concern form lacks `targetId` input and client-side validation (`Details *` empty sends `400`). |
| **UI / Responsive** | Desktop (`1280x720`) & Mobile (`390x844`) Header & Toasts | **BROKEN** | Signed-in desktop header collapses searchbox to `13.6px` and overlaps `<h1>`/action pills; mobile header is `230.4px` tall and occludes scrolled content; bottom-right toasts overlap buttons/badges. |
| **Operations** | Payments, Live GPS, Notifications, Offline SW, Disputes | **PLANNED** | Not implemented yet (planned across Stages 06–13). |
