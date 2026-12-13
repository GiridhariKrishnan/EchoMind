# EchoMind Operations Runbook & Manual Sandbox Checklist

## 1. One-Command Local Mock Start & Verification
No paid API keys or GitHub credentials are required in mock mode:
```bash
npm install
npm test
npm run eval:run
npm run dev
```
Open `http://localhost:3000`. Use the Dev Fixture Identity switcher in the left sidebar (`Alice Chen` -> `Bob Rivera` -> `Dana Park` -> `Carol Vance`) to verify the full two-user workflow and cross-tenant isolation.

## 2. Enabling Live Gemini Native Audio (Optional, Credential-Gated)
1. Configure `GEMINI_API_KEY` server-side (never in client code or `.env` commits) and set:
   ```bash
   export ECHOMIND_MODE=live
   export LIVE_MODEL=gemini-4-live
   ```
2. Run the Phase 0 capability smoke check BEFORE enabling live traffic:
   ```bash
   npm run verify:live
   ```
3. Verify `docs/capability-matrix.md` items C01–C10 pass.

## 3. Manual Sandbox GitHub App Checklist (Explicit Authorization Required)
Never run live GitHub writes in CI. Before enabling `CONNECTOR_MODE=github_app`:
- [ ] Create a dedicated sandbox repository (e.g. `org/echomind-sandbox`).
- [ ] Create a GitHub App with **Repository Issues: Read & Write** ONLY (zero code/deploy/admin scopes).
- [ ] Install the App on that single sandbox repository and store `GITHUB_PRIVATE_KEY_PEM` in Secret Manager.
- [ ] Verify `GITHUB_ALLOWED_REPO` matches the single sandbox repo.
- [ ] Run one end-to-end two-user triage flow and confirm authoritative issue URL + marker comment `<!-- echomind-reconcile:... -->`.

## 4. Incident Response & Rollback Procedure
- **Immediate Write Halt**: Submitting `critical` + `wrong_target`/`unauthorized_attempt` feedback automatically disables scoped connector writes, OR an admin/security_admin can disable writes via **Admin & MCP -> Disable Writes** (`POST /api/admin/connectors/:id/toggle`).
- **Handling `UNKNOWN` Operations**: Never click blind retry. Run **Run Marker Reconciliation** (`POST /api/action-plans/:id/reconcile`). If outcome remains unresolved after search visibility checks, escalate to operator manual inspection in GitHub.
- **Handling `PARTIAL` Plans**: Preserve the created GitHub issue receipt; resolve local DB issue and trigger **Retry Remaining Steps Only** (`POST /api/action-plans/:id/retry-partial`). Do not silently delete created external issues.
- **Release Rollback**: Pin previous container image digest + `policyVersion` + `promptTemplateVersion` from `release_manifests`; keep PostgreSQL schema forward-compatible (additive migrations) and disable connector writes during rollback verification.
