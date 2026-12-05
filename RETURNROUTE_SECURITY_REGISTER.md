# ReturnRoute Security & Privacy Register

Last Updated: 2026-12-05 (Stage 00 Audit Baseline)

| ID | Severity | Area | Finding & Code Location | Remediation Target |
|---|---|---|---|---|
| **SEC-001** | **CRITICAL** | Auth / Secrets | Hardcoded `AUTH_SECRET` fallback `'returnroute-dev-secret-change-in-prod'` (`src/auth/authService.js:4`) and missing from `.env.example`. | **RESOLVED (Stage 01)** |
| **SEC-002** | **CRITICAL** | DB / Ownership | `createTrip`, `createDeliveryRequest`, `createConcernReport` omit `operator_id`/`sender_id`/`reporter_id` in Supabase mode & `uuid` FK mismatch. | **RESOLVED (Stage 02)** |
| **SEC-003** | **HIGH** | Access Control | Unauthenticated `POST /api/demo/reset` enabled by default (`SEED_DEMO !== 'false'`). Now defaults to `false` in `production`. | **RESOLVED (Stage 01)** |
| **SEC-004** | **HIGH** | Access Control | Presenter PIN `4545` enforced purely client-side (`public/app.js:1190-1194`) alongside default demo accounts (`demo1234`) active when `SEED_DEMO !== 'false'`. | **Stage 01** |
| **SEC-005** | **HIGH** | CORS / Headers | Wildcard CORS `*` replaced with strict origin allowlist; CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `HSTS` added in `server.js` & `vercel.json`. | **RESOLVED (Stage 01)** |
| **SEC-006** | **HIGH** | Rate Limiting | Switched `rateLimit.js` to `req.ip` (`trust proxy = 1`) + bounded `Map` pruning (`MAX_TRACKED_KEYS = 5000`). Note: per-instance in-memory on serverless. | **MITIGATED (Stage 01)** |
| **SEC-007** | **MEDIUM** | Auth / Session | Minimum password length is 6 (`src/auth/authService.js:10`); bearer token stored in `localStorage` (`public/app.js:12`) is readable by XSS; no token revocation. | **Stage 01** |
| **SEC-008** | **MEDIUM** | AI / Abuse | Live CAIMEX calls on `POST /api/assess` now require authentication (`401` if unauthenticated when `CAIMEX_*` configured); `GET /api/concerns` requires auth and scopes to `reporterId`. | **RESOLVED (Stage 07–08)** |
| **SEC-009** | **MEDIUM** | File Upload | `validatePhotoDataUrl` verifies decoded JPEG/PNG/WebP magic bytes + 2 MB limit; `uploadCargoPhoto` uploads to private `cargo-photos` bucket in Supabase mode. | **RESOLVED (Stage 03/07)** |
| **SEC-010** | **MEDIUM** | Legacy Header | Removed all `x-demo-role` headers from `public/app.js` and `server.js` CORS headers. | **RESOLVED (Stage 01/04)** |
| **SEC-011** | **LOW** | Info Disclosure | Raw `err.message` sanitized via `safeServerError` in 500 JSON responses (`POST /api/assess` catch block remains for Stage 03). | **RESOLVED (Stage 01)** |
| **SEC-012** | **LOW** | Rate Limit Bug | `GET /api/maps/route` applies `apiLimiter` twice (`src/server.js:110, 215`). Duplicate limiter removed. | **RESOLVED (Stage 01)** |
