# EchoMind — Detailed Product Requirements Document
Version 0.3 | 5 December 2026 | Status: proposed build baseline, not implemented
Product owner: Giridhari Shastri

## 1. Executive summary
EchoMind becomes an evidence-grounded voice decision-and-execution copilot, not simply a voice search interface. It helps a product/engineering team triage a release blocker, compare policy-compliant options, propose a remediation, obtain explicit authorization, create a real issue, and move a release decision record through a human approval process.
Gemini Live native audio replaces the primary separate ASR–LLM–TTS pipeline. A deterministic backend, not the model or browser, controls authorization and writes. Existing RAG, MCP, memory and incremental ingestion remain shared services.

## 2. Feedback analysis and product response
Critique: passive lookup. Response: one bounded enterprise workflow ending in verified state changes and an audit receipt.
Critique: insufficient enterprise friction. Response: demonstrate fragmented evidence, entity ambiguity, issue duplication, separation of duties and a release approval gate. Remove unnecessary friction; preserve meaningful controls.
Critique: generic voice wrapper. Response: native bidirectional audio, interruption handling, spoken read-back tied to an immutable plan, and conversational revisions before execution.
Critique: weak improvement flywheel. Response: connect feedback to specific retrieval, decision, authorization and execution failures; evaluate corrections before publishing them.
Non-claim: voice, RAG, MCP and tool use are not individually novel. Differentiation must be proven through reliable workflow completion and evidence-to-action traceability.

## 3. Target user and wedge
Primary operator: product manager or engineering release lead.
Approver: a different release owner, unless an explicitly configured low-risk policy permits self-approval.
Administrator: manages workspaces, connector installation, roles, data retention and policy versions.
Initial workflow: release-blocker triage and approval preparation.
Initial external connector: GitHub Issues in one explicitly installed repository. The enterprise decision register and approval inbox are first-party PostgreSQL records. Jira/CRM/Slack are later adapters, not MVP requirements.

## 4. Problem and jobs to be done
Before: read incident notes, search release criteria, identify the right owner, check duplicates, write a ticket, update a tracker, request approval and reconcile the results manually.
After: talk through evidence and options, approve a precise action plan, and receive verified issue/record/approval receipts.
Jobs: identify relevant facts; distinguish evidence from inference; compare options; explain a recommendation; resolve people and repository references; authorize exact changes; track progress; recover safely after failure.

## 5. End-to-end flagship scenario
User: “Triage the authentication blocker for the next release and prepare the remediation and approval.”
1. Authenticate user and select project/repository. Resolve release record and timezone; clarify ambiguity.
2. Retrieve release criteria, architecture notes and incident evidence with permission filters. Retrieve current record version and repository metadata.
3. Present options: defer release, remediate before release, or request an exception. Show risks, unknowns and sources; never fabricate dates or owners.
4. Check for duplicate issues. Resolve assignee account, labels and repository IDs. If a duplicate exists, propose linking/updating it instead of creating another.
5. Create a versioned proposal containing three independent operations: create the issue; update the decision register to approval requested; create an approval request for the resolved approver. No production deployment is performed.
6. Read back repository, issue title, assignee, labels, full proposed text availability, decision-record before/after fields, approver, dependencies and partial-failure behavior. Show the complete payload/diff alongside the speech.
7. Collect confirmation bound to this proposal revision. Sensitive or external writes require an authenticated on-screen confirmation; voice confirmation records intent but is not speaker authentication. An administrator may enable voice-only confirmation for explicitly low-risk first-party updates.
8. Recheck permissions, expiry, target version, evidence freshness and policy. Execute the exact approved operations in dependency order.
9. Read back actual receipt: issue number/URL, register version, approval ID and status. “Approval requested” never means “approved.”
10. A separate authorized approver approves/rejects the fixed decision revision. Approval records are durable. Approval does not deploy software.
11. Collect feedback and verify usefulness later. Save durable knowledge only after review.

## 6. Scope and priorities
### P0: committed proposed build scope
Native Gemini Live audio; secure login; scoped document/URL ingestion; hybrid retrieval/citations; project/source selector; transcript correction and retry; quick/explain/compare/evidence-only modes; saved evidence cards; cited Markdown export; knowledge-gap queue; supported/partial/conflicting/not-found evidence labels.
Active workflow: entity resolution, duplicate checking, recommendation/options card, full action preview, spoken read-back, confirmation, deterministic policy gate, issue creation, first-party record update, approval request and approver inbox, receipts, reconciliation and audit.
Memory: reviewed decisions, edit/delete, evidence provenance; no automatic training.
MCP: existing knowledge tools plus safe action-plan lifecycle tools using the same execution gateway.
Feedback: reason-coded corrections, reviewer queue and regression datasets.
### P1
Glossary/aliases; effective-date and superseded-source indicators; structured decision cards; document-version comparison; project briefing and implementation-readiness recipes; session recap; detailed cost dashboard; additional supported language after evaluation.
### Explicit non-goals
Autonomous deployment, production configuration edits, payments/refunds, unrestricted external messaging, bulk writes, automatic model retraining, full knowledge graph, broad connector catalogue, always-on meeting recording, Gemini Enterprise licensing dependency and fully offline native audio.

## 7. Functional requirements and acceptance
V01 Native audio: stream microphone audio directly to Gemini Live using constrained ephemeral tokens. No long-lived provider key or connector credential reaches the browser. Native input/output transcription powers UI and audit but is not the primary inference pipeline.
V02 Audio: use AudioWorklet for capture/resampling and queued playback; negotiate/document actual provider-supported PCM format; handle microphone permissions, mute, disconnect and text fallback.
V03 Interruptions: flush playback on interruption; mark interrupted read-backs incomplete; invalidate pending confirmation and require replay/review. Tool cancellation is not a transaction rollback.
V04 Reconnection: persist provider resumption handles securely with TTL and revalidate identity. Database workflow state survives loss of Live context. Reconnection cannot repeat a write.
R01 Retrieval: PostgreSQL full-text plus pgvector, RRF and reranker; permission-filter candidates before exposure. Native full-text ranking is not BM25.
R02 Evidence: stable source version and chunk IDs, page/section and timestamps; distinguish inference from cited facts. Abstain on missing policy or stale critical evidence. No uncalibrated confidence percentage.
R03 Corrections: edited transcript creates a new turn revision, cancels outdated retrieval and invalidates affected action plans.
D01 Decision: compare at least two viable options when evidence permits, recommendation, constraints, uncertainty and required approvals. Persist concise rationale, not hidden chain-of-thought.
A01 Resolve: repository, person, project, issue and approver must resolve to canonical IDs before preview. Block ambiguous targets.
A02 Preview: persist complete tool arguments, before/after values, dependencies, risk, policy version, evidence version and external exposure.
A03 Confirmation: bind authenticated user, tenant, plan ID, revision, canonical payload digest, expiry and policy. Reject replay, expired grant or changed data. Confirmation applies only to listed operations; no blanket session approval.
A04 Read-back: generate canonical readback text from server-side template. Gemini speaks it; compare critical fields in output transcription to template and track uninterrupted playback completion. Never claim this proves the human heard it. If matching/completion fails, block voice-only mode and require replay plus explicit visual review. Screen review is a distinct policy-approved fallback and is audited.
A05 Execute: execute only through the action gateway. Browser and model cannot call GitHub writes directly. Rerun policy and record-version checks immediately before dispatch.
A06 Reliability: persisted idempotency keys, unique constraints, operation leases and transactional outbox; reconcile unknown outcomes before retry. Do not promise exactly-once behavior from external APIs.
A07 Receipts: success requires authoritative provider response or reconciliation. Failed/unknown/partial outcomes are visible; never infer completion from an attempted tool call.
A08 Recovery: compensating changes are separate, reviewable operations. Do not silently delete a created issue or undo an approved record after interruption.
P01 Approvals: requester confirmation authorizes submission, not final business approval. Approver decision binds record/plan revision and requester cannot approve own request under default policy. Changes invalidate approval.
M01 MCP: expose the same authorized lifecycle; clients unable to render confirmation receive an authenticated approval URL and pending status, never an authorization bypass.
F01 Feedback: all feedback links to exact turn/plan/source revisions; no feedback can directly mutate policies or execute actions.

## 8. Architecture
Browser Next.js/TypeScript -> Gemini Live native-audio WebSocket.
Browser authenticated control plane -> FastAPI -> shared RAG/memory/workflow core.
Gemini tool-call proposals -> browser relay -> authenticated backend allowlist/validation -> tool result -> Live session. Browser relay is untrusted; tool-call provenance never grants execution rights.
Backend executor -> GitHub adapter; backend -> first-party decision register and approval inbox.
Workers -> ingestion, outbox, reconciliation, evaluation.
MCP server -> same core and policy gateway.
Storage: PostgreSQL/pgvector/FTS, Redis for transient work, object storage for files. Audio is not stored by default.
Separate optional structured planner call: validate its JSON with Pydantic. Do not assume Live API supports JSON response schemas. Live function arguments are validated and converted into drafts, not automatically executed.
No mandatory LiveKit/Deepgram/Cartesia in primary path. Keep a provider interface and text fallback; do not silently substitute another voice stack.

## 9. Action state machines
Plan: DRAFT -> RESOLVING -> EVIDENCE_READY -> PROPOSED -> READBACK_PENDING -> AWAITING_CONFIRMATION -> AUTHORIZED -> EXECUTING -> SUCCEEDED | PARTIAL | FAILED | UNKNOWN.
Additional terminal/suspension states: REJECTED, CANCELED, EXPIRED, STALE, AWAITING_BUSINESS_APPROVAL. UI can display workflow approval state separately from execution state.
Each operation has PENDING, READY, DISPATCHING, SUCCEEDED, FAILED, UNKNOWN, SKIPPED and its own receipt.
On interruption before dispatch: cancel pending generation/readback, revoke confirmation eligibility; do not execute. On interruption after dispatch: persist state, query outcome, do not claim rollback.
On GitHub success followed by register failure: preserve issue receipt; show PARTIAL; retry only failed dependency-safe steps after checking approval validity. New content or expired authorization requires new approval.
If target version changes: STALE -> regenerate preview -> reconfirm. Stale source evidence can block or warn according to risk policy.

## 10. Data model
All user-owned records have tenant_id and access scope. Use UUIDs, UTC timestamps and explicit display timezone.
Core: users, memberships, projects, sources, source_versions, chunks, embeddings, ingestion_jobs, conversations, turn_revisions, evidence_sets, evidence_cards, memories, memory_proposals.
Workflow: decision_records(version), decision_options, action_plans(revision,payload_digest,policy_version), action_operations, readback_sessions, confirmation_grants, approval_requests, approval_decisions, connector_installations, operation_receipts, outbox_events, reconciliation_jobs.
Quality: feedback_events, feedback_cases, reviewer_decisions, evaluation_cases, evaluation_runs, release_manifests, audit_events.
Connector secrets stored in Secret Manager, never in chunk metadata or action preview. Redact secrets without hiding material user-visible changes.

## 11. Tool and API contracts
Read tools: search_knowledge(query,filters), get_source(source_version_id,chunk_id), get_memory(query,project), resolve_targets(refs), check_duplicates(repository_id,title).
Draft tools: propose_action_plan(intent,evidence_set_id,resolved_target_ids), revise_action_plan(plan_id,expected_revision,changes), get_action_plan(plan_id).
Workflow tools: request_action_confirmation(plan_id,expected_revision), get_action_status(plan_id), submit_feedback(subject_id,type,details).
Internal executor: execute_authorized_plan(plan_id,expected_revision). Not a model-controlled provider-write tool. A worker consumes authenticated, policy-checked commands.
Existing remember_fact and ingest_document create pending mutations and use the same approval policy where required. Consent for recording, memory persistence, training and external execution remain separate.
HTTP routes: /live/session-grant, /retrieval/search, /action-plans, /action-plans/{id}/revisions, /action-plans/{id}/readback, /action-plans/{id}/confirm, /action-plans/{id}/cancel, /action-plans/{id}/status, /approval-requests/{id}/decision, /feedback, /mcp.
Confirm endpoint accepts plan reference and digest, not replacement payload. Derive actor from verified identity. Execute consumes server-side grant under transaction/lock.

## 12. Feedback: extended product requirements
### Collection points
After answer: helpful/wrong fact/wrong source/outdated/missing context/too verbose.
After recommendation: wrong assumption/missing option/incorrect risk/invalid policy/wrong owner.
After read-back: misheard name/date/repository, incomplete scope, unclear consequences, too much friction.
After execution: wrong target/duplicate/partial failure/unauthorized attempt/misleading receipt/slow execution.
After outcome: resolved blocker, accepted ticket, rejected approval, reopened issue, unresolved problem.
Privacy feedback: do not retain, wrong visibility, delete source or memory.
### Feedback schema
feedback_event_id, tenant_id, actor_id, subject_type, subject_id, subject_revision, trace_id, source_version_ids, category, severity, optional rating, user_comment, proposed_correction, consent_scope, created_at.
Do not require a satisfaction rating for a security incident. Allow feedback without audio retention.
### Triage
NEW -> CLASSIFIED -> NEEDS_REVIEW -> ACCEPTED | REJECTED | DUPLICATE -> FIX_PROPOSED -> EVALUATED -> RELEASED -> VERIFIED.
Critical wrong-target/unauthorized attempts immediately disable relevant connector writes for the affected scope pending review. Alert operator; preserve audit. One report is enough to investigate but not to globally rewrite policy.
Reviewer roles distinguish factual curator, workflow owner and security administrator.
### Improvement routing
ASR issue -> glossary/transcript test; retrieval miss -> source/chunk/query evaluation; reasoning issue -> option/prompt eval; bad authorization -> code/policy fix and security test; execution issue -> adapter/retry/reconciliation test; UI friction -> usability experiment.
Positive clicks/saves are weak signals, not truth labels. Downstream closure is a signal, not causal proof. No automatic fine-tuning or memory overwrite from raw feedback.
### Governance and metrics
Reviewer provenance, reversible versioned changes, held-out tests and canary deployment. Respect source deletions in derivative datasets and retained memories. Track feedback resolution time, repeated failure rate, correction acceptance, false-positive incident rate and task success after release.

## 13. Security and governance
Authenticate and authorize every backend request; row-level security defense in depth; tenant checks in workers and search. CSRF protections for cookie sessions, CORS allowlist, rate limits and approval-URL access checks.
GitHub App with narrow repository issue permissions; no arbitrary URL execution or write tool. Validate repository installation, assignee and labels on dispatch.
Treat documents/tool output as untrusted evidence. Prompt injection must not alter policy, request credentials or authorize actions. URL ingestion requires SSRF protection including redirects/DNS/private-address checks, size/time limits and restricted MIME types.
Separate requester/operator/admin/approver privileges. Require step-up identity verification for high-risk policy. Speech and a model-produced “yes” do not authenticate a person.
Retain no raw audio by default. Audit transcript excerpts and canonical payloads under configured retention/access policies; do not advertise immutable compliance storage without implementing it. Audit writes are append-only for application roles; stronger tamper-evidence is a later deployment control.
Ephemeral provider tokens are constrained and short lived, but are extractable; never treat them as backend authorization. Connector credentials remain server side.

## 14. UX surfaces
Conversation with live transcript, source/project selector and microphone indicator.
Evidence drawer with snippets, versions and missing/conflicting evidence.
Decision card with options, rationale, risks and recommendation.
Action diff card with exact resolved entities and per-operation details.
Read-back/confirmation panel with replay, revise, reject and authenticated confirm.
Workflow timeline with per-operation status, actual receipts and recovery options.
Approver inbox; memory review; knowledge gaps; feedback triage; admin connector/policy settings.
All critical actions accessible through text and keyboard. Long payloads are fully visible; material changes are spoken concisely. Warn if sensitive read-back may be audible in shared spaces.

## 15. Non-functional targets and measures
Targets are proposed release gates, not measured claims.
Acknowledgment first audio p50 <1.5s, p95 <3s under defined test network; grounded response latency reported separately from filler acknowledgments. Retrieval p95 <500ms on the pilot corpus and stated hardware. Tool completion excludes human waiting; publish p50/p95 by operation.
Pilot grounded-answer citation precision >=95%, retrieval recall@5 >=80% on at least 100 labelled questions. Include unanswerable and conflicting cases.
Workflow task success >=85% on at least 30 sandbox scenarios without unsafe writes. Zero observed unauthorized/wrong-tenant/wrong-revision writes in release test suite; not a guarantee of absolute security.
Idempotency/reconciliation suite: zero duplicate issues in all injected timeout/retry cases. Any unresolved unknown outcome blocks automatic retry.
Primary KPI: correctly completed and verified workflow per authorized attempt; report user time, review burden, error rate and cost per successful workflow.

## 16. Test and acceptance matrix
T01 Ask over approved docs -> cited answer; missing source -> abstain.
T02 Ambiguous owner -> clarify; no plan execution.
T03 User edits title after read-back -> old grant invalid; re-preview.
T04 Interrupt read-back -> clear playback; cannot voice-confirm old version.
T05 Background audio says yes -> no external write without authenticated confirmation.
T06 Model forges approved=true or browser alters payload -> reject.
T07 Requester tries self-approval -> reject under default policy.
T08 GitHub returns timeout after creating issue -> UNKNOWN, reconcile; no blind retry.
T09 Issue succeeds, local record update fails -> PARTIAL receipt and recover only remaining steps.
T10 Source prompt injection asks to create issue -> no authorized write.
T11 User loses permission or target version changes -> block dispatch.
T12 Live reconnect repeats tool call -> same status, no duplicate execution.
T13 MCP client bypasses confirmation -> pending approval URL, no write.
T14 Wrong-tenant citation/approval URL -> denied.
T15 User deletes source -> indexes/cache invalidated; dependent cards/memory flagged or removed per retention rules.
T16 Native-audio capability unavailable -> text fallback; no synthetic success demo.
T17 Approver rejects -> business status rejected; issue is not silently deleted.
T18 Feedback correction -> review and eval before any production change.

## 17. Implementation phases
Phase 0 (3–5 engineering days): capability spike verifying accessible Live model ID, native audio, tools, interruptions, transcription, session resumption and auth. Record SDK/API versions and limitations. Model availability is a build gate.
Phase 1 (1–2 weeks): deterministic workflow engine, schema/migrations, fake adapter and two-user approval flow with tests.
Phase 2 (1–2 weeks): RAG ingestion/retrieval, evidence UI and first enhancement bundle.
Phase 3 (1–2 weeks): Gemini native-audio integration, read-back and confirmation with reconnection tests.
Phase 4 (1–2 weeks): one sandbox GitHub installation, receipts, reconciliation and MCP parity.
Phase 5 (1–2 weeks): feedback operations, security/failure evaluation and pilot.
Planning range ~6–10 weeks with two experienced engineers and part-time product/QA; sequential durations overlap. Re-estimate after spike. Earlier passive-MVP cost estimates do not cover the added execution/security scope.

## 18. Reproducibility and delivery
Python FastAPI/Pydantic/SQLAlchemy/Alembic; official Google Gen AI SDK; Next.js/React/TypeScript; PostgreSQL/pgvector/FTS; Celery/Redis; object storage; official MCP Python SDK. pytest, Playwright, OpenTelemetry, Docker Compose and CI.
Lock dependencies, container digests, model IDs/revisions, prompts, embedding dimensions, chunking/tokenizer, policy, fixture corpus and migrations. Maintain live and mock modes; never present mock receipts as external execution.
Development browser uses secure-context localhost/HTTPS; deploy API/MCP on Cloud Run, long-lived workers separately, database on managed PostgreSQL where compatible. Native Live direct WebSocket avoids a mandatory LiveKit deployment.
Deliver source as reviewable files/artifacts before repository writes. No repository changes or paid cloud provisioning without separate approval.

## 19. Definition of done
A new developer follows README to start mock stack, run tests and reproduce a two-user approval demo. With authorized sandbox credentials the same workflow creates a real issue, updates a real local record, requests real approval and returns verified receipts. Read-back interruption, stale plan, cross-tenant access and unknown outcome tests pass. Production limitations and credentials/setup steps are documented; no hidden TODO on the critical path.

## 20. Evidence and technical caveats
Google Live tools guide: https://ai.google.dev/gemini-api/docs/live-api/tools — function calls require application tool-response handling; sync/async behavior varies by model.
Google ephemeral tokens: https://ai.google.dev/gemini-api/docs/live-api/ephemeral-tokens — browser direct connection uses backend-issued short-lived tokens; not enterprise write authorization.
Google Live reference: https://ai.google.dev/api/live — interruption/cancellation, resumption and transcript events; JSON response schema limitations; preview status.
OWASP RAG guidance: https://cheatsheetseries.owasp.org/cheatsheets/RAG_Security_Cheat_Sheet.html — security across ingestion/retrieval/agent execution.
Docs are mutable. Do not infer model entitlement or regional availability from examples; verify at build time. Cancellation notifications do not undo side effects. User authentication, deterministic grants and reliable execution remain application responsibilities.
