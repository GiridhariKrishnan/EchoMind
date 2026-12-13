/**
 * EchoMind Core Domain Schema & Contracts
 * Mirrors PostgreSQL tables (tenant_id, optimistic version, UTC timestamps)
 * and deterministic state machines defined in EchoMind Detailed PRD v0.3.
 */

export type TenantId = string;
export type UserRole =
  | 'requester'
  | 'approver'
  | 'admin'
  | 'factual_curator'
  | 'workflow_owner'
  | 'security_admin';

export interface UserIdentity {
  userId: string;
  tenantId: TenantId;
  email: string;
  displayName: string;
  githubLogin?: string;
  roles: UserRole[];
  authMode: 'dev_fixture' | 'oidc_verified';
  stepUpVerifiedAt?: string;
}

export interface Project {
  projectId: string;
  tenantId: TenantId;
  name: string;
  releaseTag: string;
  timezone: string;
  repositoryId: string;
  repositoryFullName: string;
}

export interface ConnectorInstallation {
  installationId: string;
  tenantId: TenantId;
  provider: 'github_issues';
  mode: 'fake' | 'github_app';
  repositoryId: string;
  repositoryFullName: string;
  allowedLabels: string[];
  writesEnabled: boolean;
  killSwitchTrippedAt?: string;
  killSwitchReason?: string;
  killSwitchFeedbackId?: string;
  updatedAt: string;
}

export type EvidenceStatus = 'supported' | 'partial' | 'conflicting' | 'not-found';
export type AnswerMode = 'quick' | 'explain' | 'compare' | 'evidence-only';

export interface SourceDocument {
  sourceId: string;
  tenantId: TenantId;
  projectId: string;
  title: string;
  kind: 'release_notes' | 'policy' | 'incident' | 'architecture' | 'url' | 'upload';
  sourceUri: string;
  versionId: string;
  versionNumber: number;
  contentHash: string;
  effectiveDate: string;
  supersededByVersionId?: string;
  isOutdated?: boolean;
  containsPromptInjection?: boolean;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentChunk {
  chunkId: string;
  sourceId: string;
  sourceVersionId: string;
  tenantId: TenantId;
  projectId: string;
  sectionTitle: string;
  pageOrOffset: string;
  text: string;
  embedding: number[];
  embeddingModelRevision: string;
  embeddingDimensions: number;
  createdAt: string;
}

export interface Citation {
  citationId: string;
  sourceId: string;
  sourceTitle: string;
  sourceVersionId: string;
  chunkId: string;
  sectionTitle: string;
  pageOrOffset: string;
  snippet: string;
  effectiveDate: string;
  isOutdated: boolean;
  injectionDetected: boolean;
  ftsScore: number;
  vectorScore: number;
  rrfScore: number;
}

export interface EvidenceSet {
  evidenceSetId: string;
  tenantId: TenantId;
  projectId: string;
  query: string;
  answerMode: AnswerMode;
  status: EvidenceStatus;
  statusRationale: string;
  conflictSummary?: string;
  evidenceVersion: string;
  citations: Citation[];
  knownFacts: string[];
  inferences: string[];
  missingInformation: string[];
  createdAt: string;
}

export interface SavedEvidenceCard {
  cardId: string;
  tenantId: TenantId;
  projectId: string;
  actorId: string;
  title: string;
  citation: Citation;
  evidenceStatus: EvidenceStatus;
  flaggedSourceDeleted: boolean;
  createdAt: string;
}

export interface KnowledgeGap {
  gapId: string;
  tenantId: TenantId;
  projectId: string;
  query: string;
  reason: string;
  status: 'open' | 'resolved';
  createdBy: string;
  createdAt: string;
}

export interface MemoryProposal {
  proposalId: string;
  tenantId: TenantId;
  projectId: string;
  proposedBy: string;
  content: string;
  sourceVersionIds: string[];
  status: 'pending' | 'approved' | 'rejected' | 'flagged_source_deleted';
  reviewedBy?: string;
  reviewedAt?: string;
  createdAt: string;
}

export interface TurnRevision {
  turnId: string;
  revision: number;
  conversationId: string;
  tenantId: TenantId;
  role: 'user' | 'assistant' | 'system';
  text: string;
  inputChannel: 'voice' | 'text' | 'transcript_correction';
  evidenceSetId?: string;
  supersededByRevision?: number;
  createdAt: string;
}

export interface DecisionOption {
  optionId: string;
  label: string;
  summary: string;
  risks: string[];
  unknowns: string[];
  requiredApprovals: string[];
  policyCompliant: boolean;
}

export interface DecisionRecord {
  decisionId: string;
  tenantId: TenantId;
  projectId: string;
  releaseName: string;
  timezone: string;
  version: number;
  status: 'triage_open' | 'approval_requested' | 'remediation_in_progress' | 'deferred' | 'closed';
  businessApprovalStatus: 'not_requested' | 'pending' | 'approved' | 'rejected';
  summary: string;
  recommendedOptionId: string;
  rationale: string;
  linkedIssueUrl?: string;
  linkedIssueNumber?: number;
  options: DecisionOption[];
  updatedAt: string;
}

export type ActionPlanState =
  | 'DRAFT'
  | 'RESOLVING'
  | 'EVIDENCE_READY'
  | 'PROPOSED'
  | 'READBACK_PENDING'
  | 'AWAITING_CONFIRMATION'
  | 'AUTHORIZED'
  | 'EXECUTING'
  | 'SUCCEEDED'
  | 'PARTIAL'
  | 'FAILED'
  | 'UNKNOWN'
  | 'REJECTED'
  | 'CANCELED'
  | 'EXPIRED'
  | 'STALE';

export type OperationState =
  | 'PENDING'
  | 'READY'
  | 'DISPATCHING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'UNKNOWN'
  | 'SKIPPED';

export type OperationKind =
  | 'github_create_issue'
  | 'decision_record_update'
  | 'approval_request_create';

export interface ResolvedTargets {
  repositoryId: string;
  repositoryFullName: string;
  assigneeId: string;
  assigneeLogin: string;
  assigneeDisplayName: string;
  labels: string[];
  approverId: string;
  approverDisplayName: string;
  decisionRecordId: string;
  decisionRecordVersion: number;
  duplicateCheckPassed: boolean;
  similarIssueNumbers: number[];
}

export interface OperationReceipt {
  receiptId: string;
  operationId: string;
  provider: 'github_fake' | 'github_app' | 'postgres_local';
  isMockProvider: boolean;
  status: 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
  externalId?: string;
  externalUrl?: string;
  localVersion?: number;
  reconciliationMarker?: string;
  reconciledAt?: string;
  errorMessage?: string;
  recordedAt: string;
}

export interface ActionOperation {
  operationId: string;
  kind: OperationKind;
  title: string;
  idempotencyKey: string;
  dependsOn: string[];
  externalExposure: boolean;
  riskLevel: 'low' | 'medium' | 'high';
  args: Record<string, unknown>;
  beforeValues: Record<string, unknown>;
  afterValues: Record<string, unknown>;
  state: OperationState;
  receipt?: OperationReceipt;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  attempts: number;
}

export interface ReadbackSession {
  readbackId: string;
  planId: string;
  planRevision: number;
  payloadDigest: string;
  canonicalText: string;
  criticalTokens: string[];
  outputTranscript: string;
  coveredTokens: string[];
  missingTokens: string[];
  coverageRatio: number;
  interrupted: boolean;
  playbackCompleted: boolean;
  mode: 'voice' | 'accessible_text_review';
  sharedSpaceWarningShown: boolean;
  eligibleForConfirmation: boolean;
  ineligibilityReason?: string;
  createdAt: string;
  completedAt?: string;
}

export interface ConfirmationGrant {
  grantId: string;
  tenantId: TenantId;
  actorId: string;
  planId: string;
  planRevision: number;
  payloadDigest: string;
  allowedOperationIds: string[];
  policyVersion: string;
  channel: 'authenticated_screen' | 'accessible_text_review';
  readbackId: string;
  issuedAt: string;
  expiresAt: string;
  consumedAt?: string;
  consumedByWorker?: string;
  revokedAt?: string;
  revocationReason?: string;
}

export interface ActionPlan {
  planId: string;
  tenantId: TenantId;
  projectId: string;
  conversationId: string;
  createdBy: string;
  revision: number;
  state: ActionPlanState;
  policyVersion: string;
  evidenceSetId: string;
  evidenceVersion: string;
  sourceVersionIds: string[];
  resolvedTargets: ResolvedTargets;
  operations: ActionOperation[];
  hiddenExecutionMetadata: {
    installationId: string;
    correlationMarker: string;
    connectorMode: 'fake' | 'github_app';
    policyRequireDistinctApprover: boolean;
  };
  payloadDigest: string;
  activeReadbackId?: string;
  activeGrantId?: string;
  approvalRequestId?: string;
  invalidatedReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalRequest {
  approvalRequestId: string;
  tenantId: TenantId;
  projectId: string;
  planId: string;
  planRevision: number;
  payloadDigest: string;
  decisionRecordId: string;
  decisionRecordVersion: number;
  requesterId: string;
  requesterName: string;
  assignedApproverId: string;
  assignedApproverName: string;
  summary: string;
  linkedIssueUrl?: string;
  status: 'pending' | 'approved' | 'rejected' | 'invalidated';
  decision?: {
    decidedBy: string;
    decidedByName: string;
    outcome: 'approved' | 'rejected';
    comment: string;
    decidedAt: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface OutboxEvent {
  outboxId: string;
  tenantId: TenantId;
  planId: string;
  planRevision: number;
  operationId: string;
  idempotencyKey: string;
  status: 'queued' | 'leased' | 'completed' | 'failed' | 'unknown_pending_reconcile';
  leaseOwner?: string;
  leaseExpiresAt?: string;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface ReconciliationJob {
  jobId: string;
  tenantId: TenantId;
  planId: string;
  operationId: string;
  reconciliationMarker: string;
  status: 'pending' | 'reconciled_found' | 'operator_review_required';
  checksPerformed: number;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export type FeedbackStage =
  | 'answer'
  | 'recommendation'
  | 'readback'
  | 'execution'
  | 'outcome'
  | 'privacy';

export type FeedbackSeverity = 'low' | 'medium' | 'high' | 'critical';

export type FeedbackTriageStatus =
  | 'NEW'
  | 'CLASSIFIED'
  | 'NEEDS_REVIEW'
  | 'ACCEPTED'
  | 'REJECTED'
  | 'DUPLICATE'
  | 'FIX_PROPOSED'
  | 'EVALUATED'
  | 'RELEASED'
  | 'VERIFIED';

export interface FeedbackEvent {
  feedbackEventId: string;
  tenantId: TenantId;
  actorId: string;
  actorName: string;
  stage: FeedbackStage;
  subjectType: 'turn' | 'evidence_set' | 'decision_record' | 'action_plan' | 'readback' | 'receipt';
  subjectId: string;
  subjectRevision: string;
  traceId: string;
  sourceVersionIds: string[];
  category: string;
  severity: FeedbackSeverity;
  rating?: number;
  userComment: string;
  proposedCorrection?: string;
  consentScope: 'internal_review_only' | 'anonymized_eval_dataset' | 'privacy_deletion_request';
  triageStatus: FeedbackTriageStatus;
  assignedReviewerRole?: 'factual_curator' | 'workflow_owner' | 'security_admin';
  reviewerDecisionNote?: string;
  evalCaseId?: string;
  triggeredKillSwitch: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEvent {
  auditId: string;
  tenantId: TenantId;
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  traceId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface PolicyConfig {
  policyVersion: string;
  requireDistinctApprover: boolean;
  allowVoiceOnlyForExternalWrites: boolean;
  allowVoiceOnlyForLowRiskLocalUpdates: boolean;
  grantTtlSeconds: number;
  maxEvidenceAgeDays: number;
  requireStepUpForHighRisk: boolean;
}

export interface WorkspaceMetrics {
  totalAuthorizedAttempts: number;
  completedWorkflows: number;
  partialWorkflows: number;
  unknownWorkflows: number;
  failedWorkflows: number;
  blockedUnauthorizedAttempts: number;
  feedbackTotal: number;
  feedbackClosed: number;
  ackLatencyP50Ms: number;
  groundedAnswerLatencyP50Ms: number;
  estimatedCostPerSuccessUsd: number | null;
  measurementDisclaimer: string;
}
