# ReturnRoute System Architecture

Last Updated: 2026-12-05 (Stage 00 Baseline)

## 1. High-Level Topology
```text
Browser SPA (public/index.html, public/app.js, public/styles.css)
   │
   ├── GET /_vercel/insights/script.js  [Currently 404 on Vercel]
   └── HTTPS /api/*  ──► Vercel Node Serverless (api/index.js -> src/server.js)
                             │
                             ├── Auth & RBAC (src/auth/authService.js: scrypt + HMAC-SHA256)
                             ├── Rate Limiter (src/middleware/rateLimit.js: in-memory Map)
                             ├── Domain Logic (src/domain/matching.js, src/domain/safety.js)
                             ├── Maps Adapter (src/maps/googleMapsAdapter.js -> Google Distance Matrix or Schematic)
                             ├── AI Adapter (src/ai/caimexAdapter.js -> CAIMEX API or Demo Fallback)
                             └── Persistence (src/data/store.js)
                                   ├── Supabase PostgREST (when URL + ANON + SERVICE_ROLE set)
                                   └── Local JSON + Memory (data/store.json + memoryStore)
```

## 2. Backend & Serverless Entrypoints
- `vercel.json`: Routes `/api/(.*)` to `api/index.js` (`@vercel/node`) and `/(.*)` to `public/$1` (`@vercel/static`).
- `api/index.js`: Imports `createApp` from `src/server.js` and exports the Express app instance.
- `src/server.js`: Configures CORS, `express.json({ limit: '4mb' })`, rate limiters, API routes (`/api/auth/*`, `/api/health`, `/api/ai/prompt-info`, `/api/maps/route`, `/api/trips`, `/api/assess`, `/api/requests`, `/api/requests/:id/status`, `/api/concerns`, `/api/demo/reset`), static serving of `public/`, and SPA fallback `* -> public/index.html`.

## 3. Data & Persistence Architecture
- **PostgreSQL Schema (`supabase/schema.sql`)**:
  - `app_users`: Custom auth table (`id text PK`, `email unique`, `password_hash`, `role`). RLS enabled with zero policies (service-role only).
  - `profiles`: Linked to `auth.users(id)` (`uuid PK`), unused by `app_users` custom auth flow.
  - `trips`: `id text PK`, `operator_id uuid -> profiles(id)`, `origin`, `destination`, `stops text[]`, `departure_date`, `available_capacity_kg`, `status`.
  - `delivery_requests`: `id text PK`, `trip_id -> trips(id)`, `sender_id uuid -> profiles(id)`, `assessment_badge`, `assessment_summary jsonb`, `sender_confirmed_assessment`, `handover_note`, `status`.
  - `concern_reports`: `id text PK`, `reporter_id uuid -> profiles(id)`, `target_type`, `target_id`, `reason`, `details`, `status`.
  - Storage: Private `cargo-photos` bucket (not yet wired to `POST /api/assess`).
- **Known Architectural Gap**: `store.js` creates `usr-...` text IDs in `app_users`, while `trips`/`delivery_requests`/`concern_reports` expect `uuid` FKs to `profiles(id)` and `store.js` currently omits those FK columns on Supabase insert.

## 4. External Integrations & Environment Variables
| Integration | Env Vars Used | Current Runtime Behavior |
|---|---|---|
| Auth Tokens | `AUTH_SECRET` | **Critical Gap:** Defaults to hardcoded dev string if unset; missing from `.env.example`. |
| Supabase | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET` | Active only if first 3 are set; otherwise falls back to `data/store.json` + memory. |
| CAIMEX AI | `CAIMEX_API_URL`, `CAIMEX_API_KEY`, `CAIMEX_MODEL`, `CAIMEX_TIMEOUT_MS`, `CAIMEX_MAX_RETRIES` | Falls back to deterministic rule-based Demo Mode if unconfigured or failing. |
| Google Maps | `GOOGLE_MAPS_API_KEY` | Uses Distance Matrix API (24h memory cache) if set; otherwise schematic Zimbabwe corridor graph. |
| Server / Limits | `PORT`, `NODE_ENV`, `SEED_DEMO`, `RATE_LIMIT_API_PER_MIN`, `RATE_LIMIT_AI_PER_MIN` | `SEED_DEMO` defaults to `true` (`!== 'false'`). |
| Payments / GPS / Messaging | None | Not implemented (`PLANNED`). |

## 5. Frontend Architecture (`public/`)
- Vanilla ES module SPA (`public/app.js`, 1,277 lines) + `public/index.html` (822 lines) + `public/styles.css` (1,556 lines).
- Views: `#view-explore`, `#view-send`, `#view-operator`, `#view-safety`, `#view-auth` (managed via `switchView()`).
- Global state object (`state`) tracks `trips`, `requests`, `user`, `token`, `selectedTripId`, `selectedTown`, `selectedCorridor`, `assessment`, `photoDataUrl`, `hideDemoInfo`, and `theme`.
