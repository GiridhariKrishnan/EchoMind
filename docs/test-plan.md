# EchoMind Test Plan & Verification Disclosure

## Executed Automated Checks (Sandbox)
| Suite | Command | Scope |
|---|---|---|
| Core & Security Unit Suite (T01–T18) | `npm test` (`tsx --test src/core/__tests__/*.test.ts`) | 21 tests covering T01–T18, canonical JSON SHA-256 digest, SSRF URL guard, startup dev-auth guard, worker lease crash recovery, delayed reconciliation, duplicate dispatch race, and scoped kill-switch. |
| Quality & Workflow Evaluation Harness | `npm run eval:run` (`tsx scripts/run_eval_suite.ts`) | 105 labelled QA questions (approved, conflicting, unanswerable, prompt-injection, cross-tenant) + 32 deterministic workflow scenarios. |
| TypeScript & Production Build | `npm run lint && npm run build` | Zero type errors, Vite PWA bundle + Workbox service worker build. |
| Headless Browser E2E Verification | `playwright-cli` against `http://localhost:3000` | Full flagship 2-user workflow (Alice -> Bob), Evidence Drawer, Transcript Correction, Barge-In T04, Voice-Only T05, Self-Approval Block T07, Approval & Feedback views, zero console/network errors. |

## Explicitly NOT RUN Checks (Environment / Credential Gated)
- **Live Gemini Native-Audio Smoke Test (`npm run verify:live` / `python3 scripts/verify_live_capabilities.py`)**: **NOT RUN** — `GEMINI_API_KEY` is unset in this sandbox.
- **Docker Compose Real PostgreSQL + pgvector + Redis Integration (`docker compose -f infra/docker-compose.yml up`)**: **NOT RUN** — `docker`, `psql`, and `redis-server` binaries are not installed in this container.
- **Live GitHub Sandbox Issue Creation**: **NOT RUN** — Requires separate explicit authorization and GitHub App sandbox credentials.
