# EchoMind Threat Model

| Threat | Entry Point | Enforced Control | Verification Test |
|---|---|---|---|
| **Prompt Injection via Ingested Docs** | Retrieved chunks in Evidence Drawer & Live context | Adversarial directives flagged (`injectionDetected`), isolated as untrusted data; model has zero write tools; execution requires canonical plan + authenticated confirmation. | `T10` |
| **Forged Confirmation / Payload Tampering** | Compromised browser relay or model emitting `approved=true` | Confirm endpoint accepts plan ID, revision, and SHA-256 digest only (rejects `overridePayload` and `modelInitiated: true`). | `T06` |
| **Background Speech / Voice-Only Hijack** | Ambient audio saying "yes" or interrupted read-back | Voice-only confirmation blocked for external writes; barge-in flushes playback and revokes confirmation eligibility; output transcript coverage does not claim human hearing. | `T04`, `T05` |
| **Self-Approval / Privilege Escalation** | Requester attempting to approve own release decision | Default policy enforces `approver_id != requester_id`; separate two-user approval bound to plan revision. | `T07` |
| **Cross-Tenant Data / Approval Leakage** | Cross-tenant RAG query, MCP tool call, or approval URL | Mandatory `tenant_id` pre-filtering before scoring/exposure, server tenant assertion on every mutation, and PostgreSQL RLS policies. | `T14` |
| **URL Ingestion SSRF** | User-supplied URL in `/api/sources` | `validateSafeIngestionUrl` restricts schemes to HTTP(S), rejects embedded credentials, blocks `localhost`, `.internal`, `169.254.169.254`, and private IPv4/IPv6 CIDRs. | Unit SSRF suite |
| **Dev Auth Left Enabled in Production** | Misconfigured deployment env | Startup validator hard-fails if `ECHOMIND_ENV=production` and `ALLOW_DEV_FIXTURE_AUTH=true`. | Startup guard test |
| **Wrong-Target / Unauthorized Execution Incident** | Critical feedback report | `severity=critical` + `wrong_target`/`unauthorized_attempt` immediately trips scoped connector `writesEnabled=false` kill-switch pending `security_admin` review. | `T18` |

## Explicit Non-Claims
- Passing test suites demonstrates zero observed unauthorized writes in tested scenarios; it does **not** constitute a mathematical guarantee of absolute security or external compliance certification.
- Ephemeral provider tokens constrain browser WebSocket access but are extractable from client memory and are never treated as backend authorization.
