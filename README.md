# EchoMind — Release-Blocker Decision & Execution Copilot

EchoMind is an evidence-grounded Gemini Live native-audio decision-and-execution copilot for enterprise release-blocker triage. It combines hybrid RAG retrieval, deterministic canonical action planning, spoken read-back with authenticated confirmation, idempotent GitHub Issues + local decision register execution, separate two-user business approval, MCP parity, and reason-coded feedback governance.

## Quick Start (Offline Mock Mode — Zero Paid Credentials)

```bash
npm install
npm test            # Runs 21 deterministic tests covering T01–T18 + security invariants
npm run eval:run    # Runs 105-question QA + 32-scenario workflow evaluation harness
npm run dev         # Starts Express control plane + Vite React PWA on http://localhost:3000
```

## Docker Compose Stack (PostgreSQL + pgvector + Redis + Mock App)

```bash
docker compose -f infra/docker-compose.yml up --build
```

## Live Mode Verification (Credential-Gated)

Live Gemini native audio (`gemini-4-live` on `v1beta`) is strictly opt-in and never runs in default CI:

```bash
export GEMINI_API_KEY="<your-key>"
export ECHOMIND_MODE=live
export LIVE_MODEL=gemini-4-live
npm run verify:live
```

## Key Documentation
- `docs/capability-matrix.md` — Phase 0 Gemini Live SDK capability matrix & caveats
- `docs/architecture.md` — System architecture Mermaid diagram & security boundaries
- `docs/threat-model.md` — Threat matrix, mitigations, and explicit non-claims
- `docs/runbook.md` — Operations runbook, GitHub App sandbox checklist, and rollback guide
- `docs/test-plan.md` — Executed tests and honest disclosure of NOT RUN checks
- `packages/core/migrations/001_initial_schema.sql` — PostgreSQL + pgvector + FTS + RLS migration
- `packages/core/prompts/system_instruction_v1.md` — Versioned runtime system instruction template

## Known Limitations
- Offline mock mode uses deterministic 384-dim feature-hash embeddings (`deterministic-hash-384-v1`) and `FakeGitHubAdapter` (`isMock: true`). Never treat mock receipts as live external GitHub writes.
- PostgreSQL full-text ranking (`ts_rank_cd`) is explicitly labeled FTS, not BM25.
- GitHub Issues API does not guarantee native idempotency; post-dispatch timeouts transition to `UNKNOWN` and require marker reconciliation or operator review rather than blind retry.
