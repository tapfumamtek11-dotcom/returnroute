# ReturnRoute Agent Roster & Orchestration Protocol

Last Updated: 2026-12-05 (Stage 00)

## Permanent Leadership Roles
| Role | Assigned Agent / Capability | Authority & Responsibility |
|---|---|---|
| Chief Architect / Orchestrator | Primary Coordinator (`self`) | Owns architectural integrity, stage sequencing (00–14), task board governance, and final integration gates. |
| Independent QA Lead | Independent `research` & `browser` verification subagents | Verifies implemented fixes end-to-end on backend, tests, and live browser viewports; cannot approve own code. |
| Cybersecurity & Privacy Reviewer | Security `research` subagent | Audits auth, RBAC, secrets, RLS, input validation, uploads, headers, rate limits, and PII minimization. |
| Product & Systems Analyst | Product/UX `research` subagent | Audits feature completeness, Zimbabwe corridor workflows, honest labeling, and async loading states. |

## Stage 00 Active Specialists
| Specialist Role | Subagent ID | Scope | Status |
|---|---|---|---|
| Stage 00 Frontend & UX Auditor | `0d8848ff-e308-4ba1-90ef-631ad639b814` | Audited `public/index.html`, `public/app.js`, `public/styles.css`, async loading states, and client workflows. | Completed |
| Stage 00 Backend & Security Auditor | `252b1d99-3365-4ca8-8d6d-e08ab7ccf850` | Audited `src/*`, `api/index.js`, `supabase/schema.sql`, `.env.example`, `vercel.json`, and `tests/returnroute.test.js`. | Completed |
| Stage 00 Live QA Auditor | `6297e233-0330-4baf-824d-be09b28cdb10` | Inspected `https://returnroute-seven.vercel.app/` at `1280x720` and `390x844` across all views and workflows. | Completed |

## Stage Activation Rules
- Activate **3–6 specialist agents** per stage (e.g., Backend Engineer, Frontend Engineer, Database Engineer, Security Reviewer, QA Verifier).
- **Separation of Duties:** Implementing agents may never approve their own work; an independent QA/Security verification pass is mandatory before closing any stage.
- **No Unverified Claims:** Every `LIVE` or `DONE` status requires observed test output, file inspection, or browser verification.
- **External Dependencies:** Missing credentials (Supabase, CAIMEX, Google Maps, Payment Provider, SMS/Email) must be flagged honestly as `BLOCKED` or explicit fallback—never fabricated.
