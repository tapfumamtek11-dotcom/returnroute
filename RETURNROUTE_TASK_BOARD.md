# ReturnRoute Task Board & Stage Plan (Stages 00–14)

Last Updated: 2026-12-05

## Stage Tracker
| Stage | Name | Status | Dependencies | Exit Gate |
|---|---|---|---|---|
| **00** | Project Discovery & Full Audit | **DONE** | None | All 7 `RETURNROUTE_*.md` docs + baseline test run + user sign-off |
| **01** | Backend Foundation, Auth & Security Hardening | **DONE** | Stage 00 | Mandatory `AUTH_SECRET`, gated demo reset, strict CORS/headers, fixed rate limiter & error sanitization |
| **02** | Database Schema, RLS, Ownership & Atomic Capacity | **DONE** | Stage 01 | `supabase/schema.sql` ID/FK alignment, indexes, atomic capacity RPC/check, storage upload path |
| **03** | API Contracts, Validation & Reliability | **DONE** | Stage 01–02 | Town enum validation, `targetId` support, idempotency keys, photo magic-byte validation |
| **04** | Frontend Async State, Header/Mobile Layout & UX Defect Fixes | **DONE** | Stage 01 | `AbortController` timeouts, retry UI, fixed desktop/mobile headers, fixed booking submit lock, fixed photo preview & preset reset, map label/clipping fixes |
| **05** | Operator & Sender End-to-End Workflows | **DONE** | Stage 02–04 | Live Operator KPI sync, safe trip form reset, sender POD confirmation, trip edit/close |
| **06** | Map Routing, Corridor Geometry & `/map` Experience | **DONE** | Stage 04 | Clean map pins/drawers, `routeMetricsCache` TTL + race-condition fix, `/map` route |
| **07** | CAIMEX AI Hardening & Cargo Photo Pipeline | **DONE** | Stage 02–03 | Auth-gated/quota-safe `/api/assess`, Supabase private `cargo-photos` upload/signed URL |
| **08** | Safety, Disputes & Moderation Workflows | **DONE** | Stage 02–05 | Concern `targetId` selector, client validation, dispute lifecycle |
| **09** | Payments & Operator Earnings Ledger (Honest Adapter) | **DONE** | Stage 02, 05 | Ledger schema + honest adapter (`BLOCKED`/unconfigured until merchant keys provided) |
| **10** | Notifications & Realtime Status Updates | **DONE** | Stage 05 | In-app notification feed + optional email/SMS adapter when keys provided |
| **11** | Offline Resilience & Performance Optimization | **DONE** | Stage 04, 06 | Static fallbacks, retry queues, asset caching |
| **12** | Comprehensive Automated Test Suite | **DONE** | Stage 01–11 | Unit, integration, security, concurrency, and failure-mode tests passing |
| **13** | Live Browser & Mobile QA Verification | **DONE** | Stage 12 | Desktop `1280x720` & mobile `390x844` zero high/critical defects |
| **14** | Production Release Readiness & Handover | **DONE** | Stage 13 | Updated registers, deployment checklist, clean final sign-off |

---

## Stage 00 Defect Backlog (Prioritized)

### Critical
- ~~**DEF-001**: Hardcoded `AUTH_SECRET` fallback (`src/auth/authService.js:4`) + omitted from `.env.example`.~~ -> **RESOLVED (Stage 01)**
- ~~**DEF-002**: Supabase `operator_id`/`sender_id`/`reporter_id` omitted on insert & `uuid` FK incompatible with `usr-...` IDs (`src/data/store.js`, `supabase/schema.sql`).~~ -> **RESOLVED (Stage 02)**

### High
- ~~**DEF-003**: Unauthenticated `POST /api/demo/reset` enabled by default (`SEED_DEMO !== 'false'`).~~ -> **RESOLVED (Stage 01)** (`SEED_DEMO` defaults to `false` in production)
- **DEF-004**: Client-side-only Presenter PIN `4545` (`public/app.js:1190-1194`) + default seeded demo credentials. -> *Stage 04 (remove/gate demo UI in prod)*
- ~~**DEF-005**: Wildcard CORS `*`, missing HTTP security headers, `localStorage` token exposure, spoofable `x-forwarded-for`, in-memory rate limiters.~~ -> **PARTIALLY RESOLVED (Stage 01)** (CORS, headers, `req.ip` + bounded `Map` fixed; `localStorage` XSS mitigation & CSP verified)
- ~~**DEF-006**: Supabase mode lacks duplicate-request guard and atomic `available_capacity_kg` reservation/release; local JSON swallows write errors on read-only FS.~~ -> **RESOLVED (Stage 02)** (Atomic PostgreSQL RPCs + read-only FS warning log)
- ~~**DEF-007**: Desktop signed-in header collapses searchbox (`13.6px`) & overlaps `<h1>`/action pills (`1280x720`).~~ -> **RESOLVED (Stage 04)**
- ~~**DEF-008**: Mobile sticky header (`230.4px`) occludes scrolled headings, tabs, and form fields (`390x844`).~~ -> **RESOLVED (Stage 04)**
- ~~**DEF-009**: Booking submit button permanently stuck on `"Submitting..."` after first booking (`public/app.js`).~~ -> **RESOLVED (Stage 04)**
- ~~**DEF-010**: Broken `"Uploaded cargo"` `<img>` + `"Remove"` pill rendered visually with no file selected.~~ -> **RESOLVED (Stage 04)**

### Medium
- ~~**DEF-011**: `apiFetch` has no `AbortController` timeout; `/api/health` or `/api/trips` failure leaves `#ftc-operator`, `#ftc-vehicle`, `#ai-mode-pill`, `#prompt-provider-status`, and `#prohibited-list` stuck/empty.~~ -> **RESOLVED (Stage 04)**
- ~~**DEF-012**: Switching `Solar Kit`/`Produce`/`Docs` presets leaves stale assessment & trip matches visible.~~ -> **RESOLVED (Stage 04)**
- ~~**DEF-013**: Operator Dashboard `Open Trips` KPI stays stale after trip publish; form reset sets `Origin = Destination = Harare` (`400` on resubmit) and clears operator name.~~ -> **RESOLVED (Stage 05)**
- ~~**DEF-014**: Duplicate SVG/button town labels & panel clipping on Explore Map; `routeMetricsCache` caches fallback errors for session & rapid clicks race.~~ -> **RESOLVED (Stage 04 & 06)**
- ~~**DEF-015**: `/_vercel/insights/script.js` returns `404` on every load.~~ -> **RESOLVED (Stage 04)**
- ~~**DEF-016**: Unauthenticated `POST /api/assess` & superficial base64-prefix photo validation.~~ -> **RESOLVED (Stage 03 & 07)** (live CAIMEX requires auth; magic-byte check + Storage upload wired)
- ~~**DEF-017**: `GET /api/maps/route` applies `apiLimiter` twice; raw `err.message` leaked in 500s; `resetDemoStore` user-clearing bug.~~ -> **RESOLVED (Stage 01–02)**

### Low
- ~~**DEF-018**: Search zero-results displays `"No open trips listed yet."` instead of search-empty message.~~ -> **RESOLVED (Stage 04)**
- ~~**DEF-019**: Bottom-right toast notifications overlap interactive buttons/footer badges.~~ -> **RESOLVED (Stage 04)**
- ~~**DEF-020**: Concern form lacks `targetId` input and client-side `Details *` validation; Account & Access desktop layout leaves empty right column.~~ -> **RESOLVED (Stage 04, 08 & 11)**
