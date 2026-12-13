import type {
  ActionPlan,
  AnswerMode,
  ApprovalRequest,
  AuditEvent,
  ConnectorInstallation,
  DecisionRecord,
  EvidenceSet,
  FeedbackEvent,
  FeedbackSeverity,
  FeedbackStage,
  FeedbackTriageStatus,
  KnowledgeGap,
  MemoryProposal,
  PolicyConfig,
  Project,
  ReadbackSession,
  ReconciliationJob,
  SavedEvidenceCard,
  SourceDocument,
  UserIdentity,
  WorkspaceMetrics,
} from '../core/types';
import type { DirectoryPerson } from '../core/fixtures';
import type { GitHubIssueRecord } from '../core/connector';

export interface WorkspaceSnapshot {
  actor: UserIdentity;
  policy: PolicyConfig;
  manifest: {
    appVersion: string;
    policyVersion: string;
    promptTemplateVersion: string;
    promptSha256: string;
    embeddingManifest: {
      provider: string;
      modelRevision: string;
      dimensions: number;
      rerankerProvider: string;
      rerankerRevision: string;
      ftsNote: string;
      bgeAdapterNote: string;
    };
    connectorMode: 'fake' | 'github_app';
    isMockConnector: boolean;
  };
  projects: Project[];
  connectors: ConnectorInstallation[];
  decisions: DecisionRecord[];
  sources: SourceDocument[];
  directory: DirectoryPerson[];
  actionPlans: ActionPlan[];
  readbacks: ReadbackSession[];
  approvalRequests: ApprovalRequest[];
  savedCards: SavedEvidenceCard[];
  knowledgeGaps: KnowledgeGap[];
  memoryProposals: MemoryProposal[];
  reconciliationJobs: ReconciliationJob[];
  feedbackEvents: FeedbackEvent[];
  issues: GitHubIssueRecord[];
  auditLog: AuditEvent[];
  metrics: WorkspaceMetrics;
}

export interface FixtureUserSummary {
  userId: string;
  tenantId: string;
  displayName: string;
  email: string;
  roles: string[];
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// Held strictly in JS memory (never localStorage or sessionStorage)
let memoryBearerToken: string | null = null;

export function setMemoryBearerToken(token: string | null): void {
  memoryBearerToken = token;
}

export function getMemoryBearerToken(): string | null {
  return memoryBearerToken;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string>) || {}),
  };
  if (memoryBearerToken) {
    headers.Authorization = `Bearer ${memoryBearerToken}`;
  }

  const resp = await fetch(path, { ...init, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new ApiClientError(
      resp.status,
      String(data.error || 'API_ERROR'),
      String(data.message || `Request failed with status ${resp.status}`),
      data.details as Record<string, unknown> | undefined
    );
  }
  return data as T;
}

export const api = {
  getFixtureIdentities: () =>
    request<{ devModeBanner: string; users: FixtureUserSummary[] }>('/api/auth/fixture-identities'),

  googleLogin: async (idToken: string, demoPersona: 'requester' | 'approver' | 'admin' = 'requester') => {
    const res = await request<{ token: string; user: UserIdentity }>('/api/auth/google-login', {
      method: 'POST',
      body: JSON.stringify({ idToken, demoPersona }),
    });
    setMemoryBearerToken(res.token);
    return res;
  },

  devLogin: async (userId: string) => {
    const res = await request<{ token: string; user: UserIdentity }>('/api/auth/dev-login', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
    setMemoryBearerToken(res.token);
    return res;
  },

  getWorkspace: () => request<WorkspaceSnapshot>('/api/workspace'),

  requestLiveSessionGrant: () =>
    request<{
      grantId: string;
      transport: string;
      liveAudioAvailable: boolean;
      model: string;
      apiVersion: string;
      inputAudioFormat: string;
      outputAudioFormat: string;
      expiresAt: string;
      wsUrl: string;
      notice: string;
    }>('/api/live/session-grant', { method: 'POST' }),

  searchKnowledge: (body: {
    query: string;
    projectId?: string;
    sourceIds?: string[];
    answerMode?: AnswerMode;
    conversationId?: string;
  }) =>
    request<{ evidenceSet: EvidenceSet; answer: string; knowledgeGap?: KnowledgeGap }>(
      '/api/retrieval/search',
      { method: 'POST', body: JSON.stringify(body) }
    ),

  recordTurn: (body: {
    conversationId: string;
    role: 'user' | 'assistant' | 'system';
    text: string;
    inputChannel: 'voice' | 'text' | 'transcript_correction';
    evidenceSetId?: string;
  }) =>
    request<{ turnId: string; revision: number; text: string; createdAt: string }>('/api/turns', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  correctTurn: (
    turnId: string,
    body: {
      conversationId: string;
      correctedText: string;
      projectId?: string;
      answerMode?: AnswerMode;
    }
  ) =>
    request<{
      newTurnRevision: { turnId: string; revision: number; text: string };
      evidenceSet: EvidenceSet;
      answer: string;
      invalidatedPlanIds: string[];
    }>(`/api/turns/${encodeURIComponent(turnId)}/correct`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  ingestSource: (body: {
    projectId: string;
    title: string;
    kind: SourceDocument['kind'];
    sourceUri: string;
    rawText: string;
    effectiveDate?: string;
  }) =>
    request<{ source: SourceDocument; chunkCount: number }>('/api/sources', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteSource: (sourceId: string) =>
    request<{
      deletedSourceId: string;
      removedChunkCount: number;
      flaggedCards: number;
      flaggedMemories: number;
      invalidatedPlans: string[];
    }>(`/api/sources/${encodeURIComponent(sourceId)}`, { method: 'DELETE' }),

  saveEvidenceCard: (body: { evidenceSetId: string; citationId: string; title?: string }) =>
    request<SavedEvidenceCard>('/api/evidence-cards', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  exportEvidenceMarkdown: (evidenceSetId: string) =>
    request<{ markdown: string }>(`/api/evidence-sets/${encodeURIComponent(evidenceSetId)}/export`),

  proposeMemory: (body: { projectId: string; content: string; sourceVersionIds: string[] }) =>
    request<MemoryProposal>('/api/memory/proposals', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  reviewMemory: (proposalId: string, decision: 'approved' | 'rejected') =>
    request<MemoryProposal>(`/api/memory/proposals/${encodeURIComponent(proposalId)}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),

  resolveTargets: (body: {
    projectId: string;
    assigneeQuery: string;
    approverQuery: string;
    labels: string[];
    issueTitle: string;
  }) =>
    request<{
      resolved: boolean;
      reason?: string;
      ambiguousAssignees?: DirectoryPerson[];
      targets?: ActionPlan['resolvedTargets'];
      similarIssues?: GitHubIssueRecord[];
    }>('/api/targets/resolve', { method: 'POST', body: JSON.stringify(body) }),

  proposeActionPlan: (body: {
    projectId: string;
    conversationId: string;
    evidenceSetId: string;
    issueTitle: string;
    issueBody: string;
    assigneeQuery: string;
    approverQuery: string;
    labels: string[];
  }) => request<{ plan: ActionPlan }>('/api/action-plans', { method: 'POST', body: JSON.stringify(body) }),

  reviseActionPlan: (
    planId: string,
    body: { expectedRevision: number; issueTitle?: string; issueBody?: string; labels?: string[] }
  ) =>
    request<{ plan: ActionPlan }>(`/api/action-plans/${encodeURIComponent(planId)}/revisions`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  startReadback: (
    planId: string,
    body: { expectedRevision: number; mode: 'voice' | 'accessible_text_review' }
  ) =>
    request<{ readback: ReadbackSession }>(
      `/api/action-plans/${encodeURIComponent(planId)}/readback/start`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  completeReadback: (
    planId: string,
    body: {
      readbackId: string;
      outputTranscript: string;
      playbackCompleted: boolean;
      interrupted: boolean;
      mode?: 'voice' | 'accessible_text_review';
    }
  ) =>
    request<{ readback: ReadbackSession; plan: ActionPlan }>(
      `/api/action-plans/${encodeURIComponent(planId)}/readback/complete`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  confirmActionPlan: (
    planId: string,
    body: {
      expectedRevision: number;
      payloadDigest: string;
      channel: 'authenticated_screen' | 'accessible_text_review' | 'voice_only';
      modelInitiated?: boolean;
    }
  ) =>
    request<{ plan: ActionPlan }>(`/api/action-plans/${encodeURIComponent(planId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  executeActionPlan: (planId: string, body?: { simulateLocalRecordFailure?: boolean }) =>
    request<{ plan: ActionPlan; approvalRequest?: ApprovalRequest; idempotentReplay?: boolean }>(
      `/api/action-plans/${encodeURIComponent(planId)}/execute`,
      { method: 'POST', body: JSON.stringify(body ?? {}) }
    ),

  retryPartialPlan: (planId: string) =>
    request<{ plan: ActionPlan; approvalRequest?: ApprovalRequest }>(
      `/api/action-plans/${encodeURIComponent(planId)}/retry-partial`,
      { method: 'POST' }
    ),

  reconcileUnknownPlan: (planId: string) =>
    request<{
      plan: ActionPlan;
      reconciliationJob: ReconciliationJob;
      approvalRequest?: ApprovalRequest;
    }>(`/api/action-plans/${encodeURIComponent(planId)}/reconcile`, { method: 'POST' }),

  cancelActionPlan: (planId: string, reason?: string) =>
    request<{ plan: ActionPlan; note: string }>(
      `/api/action-plans/${encodeURIComponent(planId)}/cancel`,
      { method: 'POST', body: JSON.stringify({ reason }) }
    ),

  decideApproval: (
    approvalRequestId: string,
    body: { expectedPlanRevision: number; outcome: 'approved' | 'rejected'; comment: string }
  ) =>
    request<{ approvalRequest: ApprovalRequest; decisionRecord: DecisionRecord }>(
      `/api/approval-requests/${encodeURIComponent(approvalRequestId)}/decision`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  submitFeedback: (body: {
    stage: FeedbackStage;
    subjectType: FeedbackEvent['subjectType'];
    subjectId: string;
    subjectRevision: string;
    category: string;
    severity: FeedbackSeverity;
    rating?: number;
    userComment: string;
    proposedCorrection?: string;
    consentScope: FeedbackEvent['consentScope'];
  }) =>
    request<{ feedback: FeedbackEvent; killSwitchTripped: boolean }>('/api/feedback', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  triageFeedback: (
    feedbackId: string,
    body: { nextStatus: FeedbackTriageStatus; note: string; evalCaseId?: string }
  ) =>
    request<FeedbackEvent>(`/api/feedback/${encodeURIComponent(feedbackId)}/triage`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  exportAnonymizedFeedback: () =>
    request<{ cases: Array<Record<string, unknown>> }>('/api/feedback/export-anonymized'),

  toggleConnector: (installationId: string, enabled: boolean, reason: string) =>
    request<ConnectorInstallation>(
      `/api/admin/connectors/${encodeURIComponent(installationId)}/toggle`,
      { method: 'POST', body: JSON.stringify({ enabled, reason }) }
    ),

  setFaults: (body: {
    timeoutAfterCreate?: boolean;
    reconciliationDelayChecks?: number;
    failHard?: boolean;
  }) =>
    request<{
      faults: { timeoutAfterCreate: boolean; reconciliationDelayChecks: number; failHard: boolean };
    }>('/api/admin/faults', { method: 'POST', body: JSON.stringify(body) }),

  resetWorkspace: () =>
    request<{ status: string; snapshot: WorkspaceSnapshot }>('/api/admin/reset', {
      method: 'POST',
    }),

  callMcp: (method: 'tools/list' | 'tools/call', params?: Record<string, unknown>) =>
    request<{ jsonrpc: string; id: string; result?: unknown; error?: { message: string } }>('/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: `mcp_${Date.now()}`, method, params }),
    }),
};
