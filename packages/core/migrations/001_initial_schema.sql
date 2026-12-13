-- EchoMind Initial Schema Migration (PostgreSQL 16 + pgvector + Native FTS + RLS)
-- Source of truth for durable workflow state, authorization ledger, RAG provenance, and audit log.
-- Redis is transient transport/cache ONLY and is NEVER used as an authorization ledger.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

-- ============================================================================
-- 1. CORE IDENTITY, TENANCY & KNOWLEDGE PROVENANCE
-- ============================================================================

CREATE TABLE users (
  user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  github_login TEXT,
  external_oidc_sub TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, email)
);

CREATE TABLE memberships (
  membership_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES users(user_id),
  role TEXT NOT NULL CHECK (role IN ('requester', 'approver', 'admin', 'factual_curator', 'workflow_owner', 'security_admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, role)
);

CREATE TABLE projects (
  project_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  release_tag TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  repository_id TEXT NOT NULL,
  repository_full_name TEXT NOT NULL,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sources (
  source_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  source_uri TEXT NOT NULL,
  effective_date DATE NOT NULL,
  is_outdated BOOLEAN NOT NULL DEFAULT FALSE,
  contains_prompt_injection BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE source_versions (
  source_version_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  source_id UUID NOT NULL REFERENCES sources(source_id),
  version_number INT NOT NULL,
  content_hash TEXT NOT NULL,
  superseded_by_version_id UUID REFERENCES source_versions(source_version_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_id, version_number)
);

CREATE TABLE chunks (
  chunk_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  source_id UUID NOT NULL REFERENCES sources(source_id),
  source_version_id UUID NOT NULL REFERENCES source_versions(source_version_id),
  section_title TEXT NOT NULL,
  page_or_offset TEXT NOT NULL,
  text_content TEXT NOT NULL,
  fts_vector TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', section_title || ' ' || text_content)) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_chunks_tenant_project ON chunks(tenant_id, project_id);
CREATE INDEX idx_chunks_fts ON chunks USING GIN (fts_vector);

CREATE TABLE embeddings (
  embedding_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  chunk_id UUID NOT NULL REFERENCES chunks(chunk_id) ON DELETE CASCADE,
  model_revision TEXT NOT NULL,
  dimensions INT NOT NULL,
  vector_data vector(1024),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_embeddings_tenant ON embeddings(tenant_id);

CREATE TABLE ingestion_jobs (
  job_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  source_uri TEXT NOT NULL,
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE conversations (
  conversation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  actor_id UUID NOT NULL REFERENCES users(user_id),
  resumption_handle_encrypted TEXT,
  resumption_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE evidence_sets (
  evidence_set_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  query_text TEXT NOT NULL,
  answer_mode TEXT NOT NULL,
  evidence_status TEXT NOT NULL CHECK (evidence_status IN ('supported', 'partial', 'conflicting', 'not-found')),
  evidence_version TEXT NOT NULL,
  citations_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE turn_revisions (
  turn_revision_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  turn_id UUID NOT NULL,
  revision INT NOT NULL,
  conversation_id UUID NOT NULL REFERENCES conversations(conversation_id),
  tenant_id TEXT NOT NULL,
  role TEXT NOT NULL,
  transcript_text TEXT NOT NULL,
  input_channel TEXT NOT NULL,
  evidence_set_id UUID REFERENCES evidence_sets(evidence_set_id),
  superseded_by_revision INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (turn_id, revision)
);

CREATE TABLE evidence_cards (
  card_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  actor_id UUID NOT NULL REFERENCES users(user_id),
  source_version_id UUID NOT NULL REFERENCES source_versions(source_version_id),
  chunk_id UUID NOT NULL,
  title TEXT NOT NULL,
  evidence_status TEXT NOT NULL,
  flagged_source_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE memories (
  memory_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  content TEXT NOT NULL,
  source_version_ids UUID[] NOT NULL DEFAULT '{}',
  approved_by UUID NOT NULL REFERENCES users(user_id),
  flagged_source_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE memory_proposals (
  proposal_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  proposed_by UUID NOT NULL REFERENCES users(user_id),
  content TEXT NOT NULL,
  source_version_ids UUID[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'flagged_source_deleted')),
  reviewed_by UUID REFERENCES users(user_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 2. DURABLE WORKFLOW, AUTHORIZATION GRANTS, OUTBOX & RECONCILIATION
-- ============================================================================

CREATE TABLE connector_installations (
  installation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('fake', 'github_app')),
  repository_id TEXT NOT NULL,
  repository_full_name TEXT NOT NULL,
  allowed_labels TEXT[] NOT NULL DEFAULT '{}',
  writes_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  kill_switch_reason TEXT,
  kill_switch_tripped_at TIMESTAMPTZ,
  version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE decision_records (
  decision_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  release_name TEXT NOT NULL,
  timezone TEXT NOT NULL,
  version INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  business_approval_status TEXT NOT NULL,
  recommended_option_id TEXT,
  rationale TEXT NOT NULL,
  linked_issue_url TEXT,
  linked_issue_number INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE decision_options (
  option_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  decision_id UUID NOT NULL REFERENCES decision_records(decision_id),
  label TEXT NOT NULL,
  summary TEXT NOT NULL,
  risks_json JSONB NOT NULL,
  unknowns_json JSONB NOT NULL,
  policy_compliant BOOLEAN NOT NULL
);

CREATE TABLE action_plans (
  plan_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  conversation_id UUID NOT NULL,
  created_by UUID NOT NULL REFERENCES users(user_id),
  revision INT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'DRAFT','RESOLVING','EVIDENCE_READY','PROPOSED','READBACK_PENDING',
    'AWAITING_CONFIRMATION','AUTHORIZED','EXECUTING','SUCCEEDED',
    'PARTIAL','FAILED','UNKNOWN','REJECTED','CANCELED','EXPIRED','STALE'
  )),
  policy_version TEXT NOT NULL,
  evidence_set_id UUID NOT NULL REFERENCES evidence_sets(evidence_set_id),
  evidence_version TEXT NOT NULL,
  payload_digest CHAR(64) NOT NULL,
  resolved_targets_json JSONB NOT NULL,
  hidden_metadata_json JSONB NOT NULL,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (plan_id, revision)
);

CREATE TABLE action_operations (
  operation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  plan_id UUID NOT NULL REFERENCES action_plans(plan_id),
  plan_revision INT NOT NULL,
  kind TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  depends_on UUID[] NOT NULL DEFAULT '{}',
  external_exposure BOOLEAN NOT NULL,
  args_json JSONB NOT NULL,
  before_values_json JSONB NOT NULL,
  after_values_json JSONB NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PENDING','READY','DISPATCHING','SUCCEEDED','FAILED','UNKNOWN','SKIPPED')),
  attempts INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE readback_sessions (
  readback_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  plan_id UUID NOT NULL REFERENCES action_plans(plan_id),
  plan_revision INT NOT NULL,
  payload_digest CHAR(64) NOT NULL,
  canonical_text TEXT NOT NULL,
  output_transcript TEXT NOT NULL DEFAULT '',
  coverage_ratio NUMERIC(4,3) NOT NULL DEFAULT 0,
  interrupted BOOLEAN NOT NULL DEFAULT FALSE,
  playback_completed BOOLEAN NOT NULL DEFAULT FALSE,
  mode TEXT NOT NULL CHECK (mode IN ('voice','accessible_text_review')),
  eligible_for_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE confirmation_grants (
  grant_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(user_id),
  plan_id UUID NOT NULL REFERENCES action_plans(plan_id),
  plan_revision INT NOT NULL,
  payload_digest CHAR(64) NOT NULL,
  allowed_operation_ids UUID[] NOT NULL,
  policy_version TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('authenticated_screen','accessible_text_review')),
  readback_id UUID NOT NULL REFERENCES readback_sessions(readback_id),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  consumed_by_worker TEXT,
  revoked_at TIMESTAMPTZ
);

CREATE TABLE operation_receipts (
  receipt_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  operation_id UUID NOT NULL REFERENCES action_operations(operation_id),
  provider TEXT NOT NULL,
  is_mock_provider BOOLEAN NOT NULL,
  status TEXT NOT NULL,
  external_id TEXT,
  external_url TEXT,
  local_version INT,
  reconciliation_marker TEXT,
  reconciled_at TIMESTAMPTZ,
  error_message TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE outbox_events (
  outbox_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  plan_id UUID NOT NULL REFERENCES action_plans(plan_id),
  operation_id UUID NOT NULL REFERENCES action_operations(operation_id),
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  attempts INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE reconciliation_jobs (
  job_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  plan_id UUID NOT NULL REFERENCES action_plans(plan_id),
  operation_id UUID NOT NULL REFERENCES action_operations(operation_id),
  reconciliation_marker TEXT NOT NULL,
  status TEXT NOT NULL,
  checks_performed INT NOT NULL DEFAULT 0,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE approval_requests (
  approval_request_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  project_id UUID NOT NULL REFERENCES projects(project_id),
  plan_id UUID NOT NULL REFERENCES action_plans(plan_id),
  plan_revision INT NOT NULL,
  payload_digest CHAR(64) NOT NULL,
  decision_record_id UUID NOT NULL REFERENCES decision_records(decision_id),
  decision_record_version INT NOT NULL,
  requester_id UUID NOT NULL REFERENCES users(user_id),
  assigned_approver_id UUID NOT NULL REFERENCES users(user_id),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','invalidated')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE approval_decisions (
  approval_decision_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  approval_request_id UUID NOT NULL UNIQUE REFERENCES approval_requests(approval_request_id),
  decided_by UUID NOT NULL REFERENCES users(user_id),
  outcome TEXT NOT NULL CHECK (outcome IN ('approved','rejected')),
  comment TEXT NOT NULL,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 3. FEEDBACK, EVALUATION, RELEASE MANIFESTS & APPEND-ONLY AUDIT
-- ============================================================================

CREATE TABLE feedback_events (
  feedback_event_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(user_id),
  stage TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  subject_revision TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  source_version_ids TEXT[] NOT NULL DEFAULT '{}',
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  rating INT,
  user_comment TEXT NOT NULL,
  proposed_correction TEXT,
  consent_scope TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE feedback_cases (
  case_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  feedback_event_id UUID NOT NULL REFERENCES feedback_events(feedback_event_id),
  triage_status TEXT NOT NULL,
  assigned_reviewer_role TEXT NOT NULL,
  triggered_kill_switch BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE reviewer_decisions (
  reviewer_decision_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  case_id UUID NOT NULL REFERENCES feedback_cases(case_id),
  reviewer_id UUID NOT NULL REFERENCES users(user_id),
  next_status TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE evaluation_cases (
  eval_case_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  source_feedback_hash TEXT,
  category TEXT NOT NULL,
  input_json JSONB NOT NULL,
  expected_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE evaluation_runs (
  eval_run_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  manifest_id TEXT NOT NULL,
  measured_results_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE release_manifests (
  manifest_id TEXT PRIMARY KEY,
  policy_version TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  prompt_sha256 CHAR(64) NOT NULL,
  embedding_model_revision TEXT NOT NULL,
  corpus_sha256 CHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_events (
  audit_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  details_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 4. ROW-LEVEL SECURITY (DEFENSE-IN-DEPTH TENANT ISOLATION)
-- ============================================================================
-- Application connections execute: SET LOCAL app.current_tenant_id = '<tenant>';

ALTER TABLE sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE action_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE feedback_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_sources ON sources
  USING (tenant_id = current_setting('app.current_tenant_id', true));
CREATE POLICY tenant_isolation_chunks ON chunks
  USING (tenant_id = current_setting('app.current_tenant_id', true));
CREATE POLICY tenant_isolation_plans ON action_plans
  USING (tenant_id = current_setting('app.current_tenant_id', true));
CREATE POLICY tenant_isolation_approvals ON approval_requests
  USING (tenant_id = current_setting('app.current_tenant_id', true));
CREATE POLICY tenant_isolation_feedback ON feedback_events
  USING (tenant_id = current_setting('app.current_tenant_id', true));
CREATE POLICY tenant_isolation_audit ON audit_events
  USING (tenant_id = current_setting('app.current_tenant_id', true));
