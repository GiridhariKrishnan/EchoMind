# EchoMind Architecture (v0.3 Baseline)

```mermaid
flowchart TB
  subgraph Client["Browser PWA (React / TypeScript / Tailwind)"]
    UI[Triage Workbench · Evidence Drawer · Action Diff · Read-Back · Approvals · Feedback · Admin]
    AW[AudioWorklet: 16kHz PCM Capture & 24kHz Queued Playback + Barge-In Flush]
  end

  subgraph ControlPlane["Authenticated Control Plane (server.ts / FastAPI Target)"]
    AUTH[Bearer/OIDC Identity & Tenant RBAC · Prod Dev-Auth Guard]
    LIVE[Live Session Grant & v1beta WebSocket Bridge]
    MCP[MCP Gateway /mcp — 10 Tools via Shared Core]
  end

  subgraph Core["Deterministic Shared Core (src/core / packages/core)"]
    SM[Action Plan State Machine · Canonical JSON SHA-256 Digest · Read-Back Template]
    RAG[Hybrid Search: Tenant Pre-Filter + FTS + Vector + RRF + Prompt-Injection Guard]
    FB[Reason-Coded Feedback Triage & Critical Write Kill-Switch]
  end

  subgraph Data["Persistence & External Connectors"]
    PG[(PostgreSQL + pgvector + RLS — Authorization & Workflow Source of Truth)]
    RD[(Redis — Transient Queue / Ephemeral Cache Only)]
    GH[GitHubConnectorContract: FakeGitHubAdapter / GitHubAppIssuesAdapter]
    GEM[Gemini Live API v1beta — gemini-4-live]
  end

  UI -->|HTTPS + Memory Bearer Token| AUTH
  AW -->|WSS /ws/live| LIVE
  LIVE -->|v1beta BidiGenerateContent| GEM
  AUTH --> SM
  AUTH --> RAG
  AUTH --> FB
  MCP --> SM
  MCP --> RAG
  SM --> PG
  SM --> RD
  SM --> GH
  RAG --> PG
```

## Key Architectural Invariants
1. **Separation of Conversation & Durable Workflow**: Live voice turns and ephemeral resumption handles are decoupled from immutable versioned `action_plans`, `confirmation_grants`, `operation_receipts`, and `approval_requests`.
2. **Untrusted Browser & Model Boundary**: Gemini Live never receives external write tools. Browser tool-call relays are untrusted proposals; authorization requires server-verified actor identity, tenant match, canonical SHA-256 payload digest, valid read-back, and atomic grant consumption under lock.
3. **Single Shared Gateway**: HTTP routes, WebSocket tool handlers, background workers, and the `/mcp` JSON-RPC endpoint all invoke the same deterministic `EchoMindEngine` core.
