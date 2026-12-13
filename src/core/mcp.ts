import { DomainError, EchoMindEngine } from './engine';
import { AnswerMode, FeedbackSeverity, FeedbackStage, UserIdentity } from './types';

export const MCP_TOOL_CATALOG = [
  {
    name: 'search_knowledge',
    description: 'Tenant-filtered hybrid FTS + vector RRF search returning versioned chunks.',
    readOnlyHint: true,
  },
  {
    name: 'get_answer_with_citations',
    description: 'Return evidence-grounded answer with stable source version/chunk citations and evidence status.',
    readOnlyHint: true,
  },
  {
    name: 'get_memory',
    description: 'List approved reviewed durable memory items for tenant/project.',
    readOnlyHint: true,
  },
  {
    name: 'remember_fact',
    description: 'Submit a pending memory proposal requiring explicit human review before persistence.',
    readOnlyHint: false,
  },
  {
    name: 'ingest_document',
    description: 'Ingest a policy/incident document or SSRF-checked URL into tenant knowledge scope.',
    readOnlyHint: false,
  },
  {
    name: 'propose_action_plan',
    description: 'Resolve canonical targets and create a draft versioned 3-step action plan (never executes writes).',
    readOnlyHint: false,
  },
  {
    name: 'get_action_plan',
    description: 'Inspect an existing action plan revision, operations, diff, and canonical SHA-256 digest.',
    readOnlyHint: true,
  },
  {
    name: 'request_action_confirmation',
    description:
      'Never bypasses authorization: returns AWAITING_CONFIRMATION status and authenticated approval URL when client cannot render confirmation.',
    readOnlyHint: false,
  },
  {
    name: 'get_action_status',
    description: 'Return durable execution state, per-operation receipts, and separate business approval status.',
    readOnlyHint: true,
  },
  {
    name: 'submit_feedback',
    description: 'Submit reason-coded feedback linked to exact subject revision and trace ID.',
    readOnlyHint: false,
  },
] as const;

export type McpToolName = (typeof MCP_TOOL_CATALOG)[number]['name'];

/**
 * Shared MCP Gateway — wraps EchoMindEngine directly with zero duplicated policy logic.
 * MCP annotations are advisory only and never treated as security enforcement.
 * T13: Any MCP client attempting confirmation/execution receives a pending status + authenticated URL, never a bypass.
 */
export async function invokeMcpTool(
  engine: EchoMindEngine,
  actor: UserIdentity,
  toolName: string,
  args: Record<string, unknown>,
  appBaseUrl = process.env.APP_URL || 'http://localhost:3000'
): Promise<Record<string, unknown>> {
  switch (toolName) {
    case 'search_knowledge': {
      const res = engine.searchKnowledge(actor, {
        query: String(args.query ?? ''),
        projectId: args.projectId ? String(args.projectId) : undefined,
        sourceIds: Array.isArray(args.sourceIds) ? args.sourceIds.map(String) : undefined,
        answerMode: 'evidence-only',
      });
      return {
        evidenceSetId: res.evidenceSet.evidenceSetId,
        status: res.evidenceSet.status,
        citations: res.evidenceSet.citations,
      };
    }

    case 'get_answer_with_citations': {
      const res = engine.searchKnowledge(actor, {
        query: String(args.query ?? ''),
        projectId: args.projectId ? String(args.projectId) : undefined,
        answerMode: (args.answerMode as AnswerMode) || 'explain',
      });
      return {
        evidenceSetId: res.evidenceSet.evidenceSetId,
        status: res.evidenceSet.status,
        answer: res.answer,
        citations: res.evidenceSet.citations,
        knowledgeGap: res.knowledgeGap ?? null,
      };
    }

    case 'get_memory': {
      const projectId = args.projectId ? String(args.projectId) : undefined;
      const items = Array.from(engine.memoryProposals.values()).filter(
        (m) =>
          m.tenantId === actor.tenantId &&
          m.status === 'approved' &&
          (!projectId || m.projectId === projectId)
      );
      return { memories: items };
    }

    case 'remember_fact': {
      const proposal = engine.proposeMemory(actor, {
        projectId: String(args.projectId ?? ''),
        content: String(args.content ?? ''),
        sourceVersionIds: Array.isArray(args.sourceVersionIds)
          ? args.sourceVersionIds.map(String)
          : [],
      });
      return {
        status: 'PENDING_REVIEW',
        proposal,
        note: 'Memory proposals require explicit reviewer approval before becoming durable memory.',
      };
    }

    case 'ingest_document': {
      const ingested = engine.ingestSource(actor, {
        projectId: String(args.projectId ?? ''),
        title: String(args.title ?? ''),
        kind: (args.kind as 'policy' | 'incident' | 'release_notes' | 'architecture' | 'url' | 'upload') || 'upload',
        sourceUri: String(args.sourceUri ?? 'mcp://upload'),
        rawText: String(args.rawText ?? ''),
      });
      return { source: ingested.source, chunkCount: ingested.chunkCount };
    }

    case 'propose_action_plan': {
      const plan = await engine.proposeActionPlan(actor, {
        projectId: String(args.projectId ?? ''),
        conversationId: String(args.conversationId ?? 'mcp_conv'),
        evidenceSetId: String(args.evidenceSetId ?? ''),
        issueTitle: String(args.issueTitle ?? ''),
        issueBody: String(args.issueBody ?? ''),
        assigneeQuery: String(args.assigneeQuery ?? ''),
        approverQuery: String(args.approverQuery ?? ''),
        labels: Array.isArray(args.labels) ? args.labels.map(String) : ['blocker', 'security', 'release-4.2'],
      });
      return {
        planId: plan.planId,
        revision: plan.revision,
        state: plan.state,
        payloadDigest: plan.payloadDigest,
        operations: plan.operations,
        note: 'Proposal created. External writes cannot execute via MCP without authenticated user confirmation.',
      };
    }

    case 'get_action_plan': {
      const plan = engine.actionPlans.get(String(args.planId ?? ''));
      if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
      if (plan.tenantId !== actor.tenantId) {
        throw new DomainError(403, 'CROSS_TENANT_DENIED', 'Cross-tenant action plan access denied.');
      }
      return { plan };
    }

    case 'request_action_confirmation': {
      const planId = String(args.planId ?? '');
      const expectedRevision = Number(args.expectedRevision ?? 0);
      const plan = engine.actionPlans.get(planId);
      if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
      if (plan.tenantId !== actor.tenantId) {
        throw new DomainError(403, 'CROSS_TENANT_DENIED', 'Cross-tenant confirmation request denied.');
      }
      if (plan.revision !== expectedRevision) {
        throw new DomainError(409, 'REVISION_CONFLICT', 'Plan revision mismatch.');
      }
      // Explicitly ignore any forged approved=true / confirm=true field passed by an MCP client (T06/T13)
      const approvalUrl = `${appBaseUrl.replace(/\/$/, '')}/?planId=${encodeURIComponent(plan.planId)}&revision=${plan.revision}&digest=${encodeURIComponent(plan.payloadDigest)}`;
      return {
        status: 'PENDING_AUTHENTICATED_CONFIRMATION',
        authorized: false,
        executed: false,
        planId: plan.planId,
        revision: plan.revision,
        payloadDigest: plan.payloadDigest,
        approvalUrl,
        message:
          'MCP clients cannot bypass interactive authorization. Complete canonical read-back and authenticated confirmation at the approval URL.',
      };
    }

    case 'get_action_status': {
      const plan = engine.actionPlans.get(String(args.planId ?? ''));
      if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
      if (plan.tenantId !== actor.tenantId) {
        throw new DomainError(403, 'CROSS_TENANT_DENIED', 'Cross-tenant action status access denied.');
      }
      const approval = plan.approvalRequestId
        ? engine.approvalRequests.get(plan.approvalRequestId)
        : undefined;
      return {
        planId: plan.planId,
        revision: plan.revision,
        executionState: plan.state,
        operations: plan.operations.map((o) => ({
          operationId: o.operationId,
          kind: o.kind,
          state: o.state,
          receipt: o.receipt ?? null,
        })),
        businessApproval: approval
          ? {
              approvalRequestId: approval.approvalRequestId,
              status: approval.status,
              assignedApprover: approval.assignedApproverName,
              decision: approval.decision ?? null,
            }
          : null,
      };
    }

    case 'submit_feedback': {
      const res = engine.submitFeedback(actor, {
        stage: (args.stage as FeedbackStage) || 'execution',
        subjectType: (args.subjectType as 'action_plan') || 'action_plan',
        subjectId: String(args.subjectId ?? ''),
        subjectRevision: String(args.subjectRevision ?? '1'),
        category: String(args.category ?? 'other'),
        severity: (args.severity as FeedbackSeverity) || 'medium',
        userComment: String(args.userComment ?? ''),
        proposedCorrection: args.proposedCorrection ? String(args.proposedCorrection) : undefined,
        consentScope: (args.consentScope as 'internal_review_only') || 'internal_review_only',
      });
      return {
        feedbackEventId: res.feedback.feedbackEventId,
        triageStatus: res.feedback.triageStatus,
        killSwitchTripped: res.killSwitchTripped,
      };
    }

    default:
      throw new DomainError(404, 'MCP_TOOL_NOT_FOUND', `Unknown MCP tool: ${toolName}`);
  }
}
