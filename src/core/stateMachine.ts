import {
  ActionPlan,
  ActionPlanState,
  DecisionRecord,
  FeedbackTriageStatus,
  OperationState,
} from './types';

export const ALLOWED_PLAN_TRANSITIONS: Record<ActionPlanState, ActionPlanState[]> = {
  DRAFT: ['RESOLVING', 'CANCELED', 'STALE'],
  RESOLVING: ['EVIDENCE_READY', 'PROPOSED', 'FAILED', 'CANCELED', 'STALE'],
  EVIDENCE_READY: ['PROPOSED', 'CANCELED', 'STALE'],
  PROPOSED: ['READBACK_PENDING', 'REJECTED', 'CANCELED', 'STALE', 'EXPIRED'],
  READBACK_PENDING: ['AWAITING_CONFIRMATION', 'PROPOSED', 'REJECTED', 'CANCELED', 'STALE', 'EXPIRED'],
  AWAITING_CONFIRMATION: ['AUTHORIZED', 'READBACK_PENDING', 'REJECTED', 'CANCELED', 'STALE', 'EXPIRED'],
  AUTHORIZED: ['EXECUTING', 'CANCELED', 'STALE', 'EXPIRED'],
  EXECUTING: ['SUCCEEDED', 'PARTIAL', 'FAILED', 'UNKNOWN'],
  PARTIAL: ['EXECUTING', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'CANCELED'],
  UNKNOWN: ['EXECUTING', 'SUCCEEDED', 'PARTIAL', 'FAILED'],
  SUCCEEDED: [],
  FAILED: ['PROPOSED'],
  REJECTED: [],
  CANCELED: [],
  EXPIRED: ['PROPOSED'],
  STALE: ['PROPOSED'],
};

export const ALLOWED_OPERATION_TRANSITIONS: Record<OperationState, OperationState[]> = {
  PENDING: ['READY', 'SKIPPED'],
  READY: ['DISPATCHING', 'SKIPPED'],
  DISPATCHING: ['SUCCEEDED', 'FAILED', 'UNKNOWN'],
  UNKNOWN: ['SUCCEEDED', 'FAILED', 'DISPATCHING'],
  FAILED: ['READY', 'SKIPPED'],
  SUCCEEDED: [],
  SKIPPED: [],
};

export const ALLOWED_FEEDBACK_TRANSITIONS: Record<FeedbackTriageStatus, FeedbackTriageStatus[]> = {
  NEW: ['CLASSIFIED', 'NEEDS_REVIEW', 'DUPLICATE'],
  CLASSIFIED: ['NEEDS_REVIEW', 'ACCEPTED', 'REJECTED', 'DUPLICATE'],
  NEEDS_REVIEW: ['ACCEPTED', 'REJECTED', 'DUPLICATE'],
  ACCEPTED: ['FIX_PROPOSED'],
  FIX_PROPOSED: ['EVALUATED', 'REJECTED'],
  EVALUATED: ['RELEASED', 'FIX_PROPOSED'],
  RELEASED: ['VERIFIED'],
  VERIFIED: [],
  REJECTED: [],
  DUPLICATE: [],
};

export function assertPlanTransition(from: ActionPlanState, to: ActionPlanState): void {
  const allowed = ALLOWED_PLAN_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new Error(`Invalid action plan state transition: ${from} -> ${to}`);
  }
}

export function assertOperationTransition(from: OperationState, to: OperationState): void {
  const allowed = ALLOWED_OPERATION_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new Error(`Invalid operation state transition: ${from} -> ${to}`);
  }
}

export function assertFeedbackTransition(
  from: FeedbackTriageStatus,
  to: FeedbackTriageStatus
): void {
  const allowed = ALLOWED_FEEDBACK_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new Error(`Invalid feedback triage transition: ${from} -> ${to}`);
  }
}

export interface CanonicalReadbackResult {
  canonicalText: string;
  criticalTokens: string[];
}

/**
 * Deterministic server-side read-back template.
 * Never generated freeform by the LLM. Covers repository, title, assignee, labels,
 * decision-record before/after values, approver, dependencies, and partial-failure semantics.
 */
export function buildCanonicalReadback(
  plan: ActionPlan,
  decisionRecord: DecisionRecord
): CanonicalReadbackResult {
  const issueOp = plan.operations.find((op) => op.kind === 'github_create_issue');
  const recordOp = plan.operations.find((op) => op.kind === 'decision_record_update');
  const approvalOp = plan.operations.find((op) => op.kind === 'approval_request_create');

  const issueTitle = String(issueOp?.args.title ?? 'Unspecified issue');
  const labels = Array.isArray(issueOp?.args.labels)
    ? (issueOp?.args.labels as string[]).join(', ')
    : plan.resolvedTargets.labels.join(', ');
  const beforeStatus = String(recordOp?.beforeValues.status ?? decisionRecord.status);
  const afterStatus = String(recordOp?.afterValues.status ?? 'approval_requested');
  const approverName = plan.resolvedTargets.approverDisplayName;
  const repoFullName = plan.resolvedTargets.repositoryFullName;
  const assigneeLogin = plan.resolvedTargets.assigneeLogin;
  const shortDigest = plan.payloadDigest.slice(0, 12);

  const canonicalText = [
    `Action plan ${plan.planId}, revision ${plan.revision}, digest ${shortDigest}.`,
    `Notice: full payload and diff are visible on screen; ensure audio privacy if in a shared space.`,
    `Step 1 of 3 (External write): Create GitHub issue in ${repoFullName} titled "${issueTitle}", assigned to @${assigneeLogin}, with labels ${labels}.`,
    `Step 2 of 3 (Depends on Step 1): Update local decision record ${decisionRecord.decisionId} (version ${decisionRecord.version}) from "${beforeStatus}" to "${afterStatus}" and attach the created issue receipt.`,
    `Step 3 of 3 (Depends on Step 2): Create a separate business approval request assigned to ${approverName}.`,
    `Important: No production deployment will occur. Submitting this plan authorizes execution only and does not grant final business approval. If a later step fails after GitHub issue creation, EchoMind preserves the issue receipt in PARTIAL state and will not silently delete the issue.`,
    `Please review the full diff on screen and use authenticated on-screen confirmation to authorize revision ${plan.revision}.`,
  ].join(' ');

  const criticalTokens = [
    repoFullName,
    issueTitle,
    assigneeLogin,
    approverName,
    afterStatus,
    shortDigest,
    `revision ${plan.revision}`,
  ];

  return { canonicalText, criticalTokens };
}

export interface ReadbackCoverageEvaluation {
  coveredTokens: string[];
  missingTokens: string[];
  coverageRatio: number;
  passed: boolean;
}

/**
 * Evaluates output transcript coverage against canonical critical fields.
 * Never claims this proves the human heard or consented to the read-back.
 */
export function evaluateReadbackCoverage(
  criticalTokens: string[],
  outputTranscript: string
): ReadbackCoverageEvaluation {
  const normalized = outputTranscript.toLowerCase();
  const coveredTokens: string[] = [];
  const missingTokens: string[] = [];

  for (const token of criticalTokens) {
    const cleanToken = token.toLowerCase().trim();
    if (cleanToken && normalized.includes(cleanToken)) {
      coveredTokens.push(token);
    } else {
      missingTokens.push(token);
    }
  }

  const coverageRatio =
    criticalTokens.length === 0 ? 1 : coveredTokens.length / criticalTokens.length;

  return {
    coveredTokens,
    missingTokens,
    coverageRatio,
    passed: missingTokens.length === 0,
  };
}
