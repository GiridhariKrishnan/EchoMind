import {
  FakeGitHubAdapter,
  GitHubConnectorContract,
  GitHubIssueRecord,
} from './connector';
import {
  computePayloadDigest,
  generateId,
  sha256Hex,
  validateSafeIngestionUrl,
} from './crypto';
import {
  DEFAULT_POLICY_CONFIG,
  DirectoryPerson,
  FIXTURE_CONNECTORS,
  FIXTURE_DECISIONS,
  FIXTURE_DIRECTORY,
  FIXTURE_DOCUMENTS,
  FIXTURE_PROJECTS,
  FIXTURE_USERS,
  RUNTIME_SYSTEM_INSTRUCTION_TEXT,
  RUNTIME_SYSTEM_INSTRUCTION_VERSION,
} from './fixtures';
import {
  chunkTextBySections,
  detectPromptInjection,
  deterministicEmbed,
  EMBEDDING_MANIFEST,
  executeHybridRetrieval,
} from './retrieval';
import {
  assertFeedbackTransition,
  assertOperationTransition,
  assertPlanTransition,
  buildCanonicalReadback,
  evaluateReadbackCoverage,
} from './stateMachine';
import {
  ActionOperation,
  ActionPlan,
  AnswerMode,
  ApprovalRequest,
  AuditEvent,
  ConfirmationGrant,
  ConnectorInstallation,
  DecisionRecord,
  DocumentChunk,
  EvidenceSet,
  FeedbackEvent,
  FeedbackSeverity,
  FeedbackStage,
  FeedbackTriageStatus,
  KnowledgeGap,
  MemoryProposal,
  OutboxEvent,
  PolicyConfig,
  Project,
  ReadbackSession,
  ReconciliationJob,
  SavedEvidenceCard,
  SourceDocument,
  TurnRevision,
  UserIdentity,
  WorkspaceMetrics,
} from './types';

export class DomainError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface StartupValidationConfig {
  env: string;
  allowDevFixtureAuth: boolean;
  mode: 'mock' | 'live';
  liveModel?: string;
}

export function validateStartupConfig(cfg: StartupValidationConfig): void {
  if (cfg.env === 'production' && cfg.allowDevFixtureAuth) {
    throw new Error(
      'SECURITY STARTUP FAILURE: ALLOW_DEV_FIXTURE_AUTH=true is strictly forbidden when ECHOMIND_ENV=production.'
    );
  }
  if (cfg.mode === 'live' && (!cfg.liveModel || cfg.liveModel.trim() === '')) {
    throw new Error(
      'STARTUP FAILURE: LIVE_MODEL is required when ECHOMIND_MODE=live.'
    );
  }
}

export class EchoMindEngine {
  public readonly users = new Map<string, UserIdentity>();
  public readonly directory: DirectoryPerson[] = [];
  public readonly projects = new Map<string, Project>();
  public readonly connectors = new Map<string, ConnectorInstallation>();
  public readonly decisions = new Map<string, DecisionRecord>();
  public readonly sources = new Map<string, SourceDocument>();
  public readonly chunks = new Map<string, DocumentChunk>();
  public readonly evidenceSets = new Map<string, EvidenceSet>();
  public readonly savedCards = new Map<string, SavedEvidenceCard>();
  public readonly knowledgeGaps = new Map<string, KnowledgeGap>();
  public readonly memoryProposals = new Map<string, MemoryProposal>();
  public readonly turns = new Map<string, TurnRevision[]>();
  public readonly actionPlans = new Map<string, ActionPlan>();
  public readonly readbacks = new Map<string, ReadbackSession>();
  public readonly grants = new Map<string, ConfirmationGrant>();
  public readonly approvalRequests = new Map<string, ApprovalRequest>();
  public readonly outbox = new Map<string, OutboxEvent>();
  public readonly reconciliationJobs = new Map<string, ReconciliationJob>();
  public readonly feedbackEvents = new Map<string, FeedbackEvent>();
  public readonly auditLog: AuditEvent[] = [];
  public readonly liveResumptionHandles = new Map<
    string,
    { tenantId: string; userId: string; handle: string; expiresAt: string }
  >();
  public policy: PolicyConfig;
  public connector: GitHubConnectorContract;
  public readonly fakeConnector?: FakeGitHubAdapter;
  private blockedUnauthorizedCount = 0;
  private readonly ackLatenciesMs: number[] = [420, 510, 480];
  private readonly groundedLatenciesMs: number[] = [1180, 1340, 1250];
  private readonly consumedIdempotencyKeys = new Set<string>();

  constructor(opts?: { connector?: GitHubConnectorContract; policy?: PolicyConfig }) {
    this.policy = { ...(opts?.policy ?? DEFAULT_POLICY_CONFIG) };
    if (opts?.connector) {
      this.connector = opts.connector;
    } else {
      const fake = new FakeGitHubAdapter();
      this.fakeConnector = fake;
      this.connector = fake;
    }
    this.resetAndSeed();
  }

  public resetAndSeed(): void {
    this.users.clear();
    this.directory.length = 0;
    this.projects.clear();
    this.connectors.clear();
    this.decisions.clear();
    this.sources.clear();
    this.chunks.clear();
    this.evidenceSets.clear();
    this.savedCards.clear();
    this.knowledgeGaps.clear();
    this.memoryProposals.clear();
    this.turns.clear();
    this.actionPlans.clear();
    this.readbacks.clear();
    this.grants.clear();
    this.approvalRequests.clear();
    this.outbox.clear();
    this.reconciliationJobs.clear();
    this.feedbackEvents.clear();
    this.auditLog.length = 0;
    this.liveResumptionHandles.clear();
    this.consumedIdempotencyKeys.clear();
    this.blockedUnauthorizedCount = 0;
    this.policy = { ...DEFAULT_POLICY_CONFIG };
    this.fakeConnector?.seedDefaults();

    for (const u of FIXTURE_USERS) this.users.set(u.userId, { ...u, roles: [...u.roles] });
    for (const d of FIXTURE_DIRECTORY) this.directory.push({ ...d });
    for (const p of FIXTURE_PROJECTS) this.projects.set(p.projectId, { ...p });
    for (const c of FIXTURE_CONNECTORS) {
      this.connectors.set(c.installationId, { ...c, allowedLabels: [...c.allowedLabels] });
    }
    for (const dec of FIXTURE_DECISIONS) {
      this.decisions.set(dec.decisionId, {
        ...dec,
        options: dec.options.map((o) => ({
          ...o,
          risks: [...o.risks],
          unknowns: [...o.unknowns],
          requiredApprovals: [...o.requiredApprovals],
        })),
      });
    }

    for (const doc of FIXTURE_DOCUMENTS) {
      const fullText = doc.sections.map((s) => `${s.sectionTitle}\n${s.text}`).join('\n\n');
      const versionId = `${doc.sourceId}_v1`;
      const source: SourceDocument = {
        sourceId: doc.sourceId,
        tenantId: doc.tenantId,
        projectId: doc.projectId,
        title: doc.title,
        kind: doc.kind,
        sourceUri: doc.sourceUri,
        versionId,
        versionNumber: 1,
        contentHash: sha256Hex(fullText),
        effectiveDate: doc.effectiveDate,
        isOutdated: doc.isOutdated,
        supersededByVersionId: doc.supersededByVersionId,
        containsPromptInjection: doc.containsPromptInjection,
        createdAt: '2026-12-05T12:00:00Z',
        updatedAt: '2026-12-05T12:00:00Z',
      };
      this.sources.set(source.sourceId, source);

      doc.sections.forEach((sec, idx) => {
        const chunkId = `${versionId}_chk_${idx + 1}`;
        this.chunks.set(chunkId, {
          chunkId,
          sourceId: source.sourceId,
          sourceVersionId: versionId,
          tenantId: source.tenantId,
          projectId: source.projectId,
          sectionTitle: sec.sectionTitle,
          pageOrOffset: sec.pageOrOffset,
          text: sec.text,
          embedding: deterministicEmbed(`${source.title} ${sec.sectionTitle} ${sec.text}`),
          embeddingModelRevision: EMBEDDING_MANIFEST.modelRevision,
          embeddingDimensions: EMBEDDING_MANIFEST.dimensions,
          createdAt: '2026-12-05T12:00:00Z',
        });
      });
    }
  }

  public getUserById(userId: string): UserIdentity | undefined {
    return this.users.get(userId);
  }

  /**
   * Registers or refreshes a verified Google Account identity in the acme-corp demo tenant.
   * When demoPersona === 'approver', issues a distinct approver sub-identity so a single
   * signed-in Google user can exercise two-user separation-of-duties (T07) without bypassing it.
   */
  public upsertVerifiedGoogleUser(input: {
    uid: string;
    email: string;
    displayName: string;
    demoPersona: 'requester' | 'approver' | 'admin';
  }): UserIdentity {
    const safeUid = input.uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    const userId =
      input.demoPersona === 'approver'
        ? `google_approver_${safeUid}`
        : `google_${safeUid}`;

    const roles: UserIdentity['roles'] =
      input.demoPersona === 'admin'
        ? ['requester', 'approver', 'admin', 'security_admin', 'workflow_owner', 'factual_curator']
        : input.demoPersona === 'approver'
          ? ['approver', 'factual_curator']
          : ['requester', 'workflow_owner'];

    const displayName =
      input.demoPersona === 'approver'
        ? `${input.displayName} (Approver Role)`
        : input.demoPersona === 'admin'
          ? `${input.displayName} (Admin Role)`
          : input.displayName;

    const identity: UserIdentity = {
      userId,
      tenantId: 'acme-corp',
      displayName,
      email: input.email,
      roles,
      authMode: 'oidc_verified',
    };

    this.users.set(userId, identity);
    return identity;
  }

  public getSystemManifest() {
    return {
      appVersion: '0.3.0',
      policyVersion: this.policy.policyVersion,
      promptTemplateVersion: RUNTIME_SYSTEM_INSTRUCTION_VERSION,
      promptSha256: sha256Hex(RUNTIME_SYSTEM_INSTRUCTION_TEXT),
      embeddingManifest: EMBEDDING_MANIFEST,
      connectorMode: this.connector.mode,
      isMockConnector: this.connector.isMock,
    };
  }

  private audit(
    tenantId: string,
    actorId: string,
    action: string,
    resourceType: string,
    resourceId: string,
    details: Record<string, unknown>,
    traceId = generateId('trc')
  ): AuditEvent {
    const evt: AuditEvent = {
      auditId: generateId('aud'),
      tenantId,
      actorId,
      action,
      resourceType,
      resourceId,
      traceId,
      details,
      createdAt: new Date().toISOString(),
    };
    this.auditLog.unshift(evt);
    return evt;
  }

  private assertTenant(actor: UserIdentity, resourceTenantId: string, resourceDesc: string): void {
    if (actor.tenantId !== resourceTenantId) {
      this.blockedUnauthorizedCount += 1;
      this.audit(actor.tenantId, actor.userId, 'tenant_access_denied', resourceDesc, resourceTenantId, {
        attemptedTenant: resourceTenantId,
      });
      throw new DomainError(
        403,
        'CROSS_TENANT_DENIED',
        `Access denied: cross-tenant access to ${resourceDesc} is prohibited.`
      );
    }
  }

  private getTenantConnector(tenantId: string, projectId?: string): ConnectorInstallation {
    const project = projectId ? this.projects.get(projectId) : undefined;
    for (const c of this.connectors.values()) {
      if (c.tenantId !== tenantId) continue;
      if (project && c.repositoryId !== project.repositoryId) continue;
      return c;
    }
    throw new DomainError(
      404,
      'CONNECTOR_NOT_FOUND',
      'No authorized GitHub connector installation found for this tenant/project.'
    );
  }

  // =========================================================================
  // RETRIEVAL, SOURCES, ENHANCEMENTS & MEMORY (Phase 2)
  // =========================================================================

  public searchKnowledge(
    actor: UserIdentity,
    input: {
      query: string;
      projectId?: string;
      sourceIds?: string[];
      answerMode?: AnswerMode;
      conversationId?: string;
    }
  ): { evidenceSet: EvidenceSet; answer: string; knowledgeGap?: KnowledgeGap } {
    const startMs = Date.now();
    const answerMode = input.answerMode ?? 'explain';

    if (input.projectId) {
      const proj = this.projects.get(input.projectId);
      if (!proj) throw new DomainError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
      this.assertTenant(actor, proj.tenantId, 'project');
    }

    if (input.sourceIds && input.sourceIds.length > 0) {
      for (const sid of input.sourceIds) {
        const s = this.sources.get(sid);
        if (s) this.assertTenant(actor, s.tenantId, 'source');
      }
    }

    const evidenceSet = executeHybridRetrieval(
      Array.from(this.sources.values()),
      Array.from(this.chunks.values()),
      {
        tenantId: actor.tenantId,
        projectId: input.projectId,
        sourceIds: input.sourceIds,
        query: input.query,
        answerMode,
      }
    );

    this.evidenceSets.set(evidenceSet.evidenceSetId, evidenceSet);

    let knowledgeGap: KnowledgeGap | undefined;
    if (evidenceSet.status === 'not-found') {
      knowledgeGap = {
        gapId: generateId('gap'),
        tenantId: actor.tenantId,
        projectId: input.projectId || 'all',
        query: input.query,
        reason: evidenceSet.statusRationale,
        status: 'open',
        createdBy: actor.userId,
        createdAt: new Date().toISOString(),
      };
      this.knowledgeGaps.set(knowledgeGap.gapId, knowledgeGap);
    }

    const answer = this.formatGroundedAnswer(evidenceSet, answerMode);
    const elapsed = Math.max(12, Date.now() - startMs);
    this.groundedLatenciesMs.push(elapsed);

    this.audit(actor.tenantId, actor.userId, 'retrieval_search', 'evidence_set', evidenceSet.evidenceSetId, {
      query: input.query,
      answerMode,
      status: evidenceSet.status,
      citationCount: evidenceSet.citations.length,
      injectionFlaggedCount: evidenceSet.citations.filter((c) => c.injectionDetected).length,
    });

    return { evidenceSet, answer, knowledgeGap };
  }

  private formatGroundedAnswer(ev: EvidenceSet, mode: AnswerMode): string {
    if (ev.status === 'not-found') {
      return `Insufficient authorized evidence (${ev.status}). ${ev.statusRationale} Logged to the Knowledge-Gap Queue rather than guessing.`;
    }

    const cleanCitations = ev.citations.filter((c) => !c.injectionDetected);
    const citeTags = cleanCitations
      .slice(0, 3)
      .map((c) => `[${c.sourceTitle} (${c.sourceVersionId}, ${c.pageOrOffset})]`)
      .join('; ');

    if (mode === 'evidence-only') {
      return cleanCitations
        .map(
          (c) =>
            `• ${c.sourceTitle} (${c.sourceVersionId} · ${c.chunkId} · ${c.sectionTitle}): "${c.snippet}"`
        )
        .join('\n');
    }

    if (mode === 'quick') {
      const conflictNote = ev.conflictSummary ? ` Conflict flagged: ${ev.conflictSummary}` : '';
      return `Evidence status: ${ev.status.toUpperCase()}. Key finding: ${ev.knownFacts[0] || ev.statusRationale}${conflictNote} Sources: ${citeTags}`;
    }

    if (mode === 'compare') {
      return [
        `Evidence status: ${ev.status.toUpperCase()}.`,
        ev.conflictSummary ? `Policy conflict: ${ev.conflictSummary}` : null,
        `Option 1 — Remediate before v4.2 cutover (Recommended, policy-compliant): Create P0 issue in acme/auth-gateway for @priya-nair, update decision record, request Bob Rivera approval.`,
        `Option 2 — Defer v4.2 cutover: Postpone launch 7 days to preserve full soak window; impacts SSO pilot schedule.`,
        `Option 3 — Exception waiver (Non-compliant without VP+Security): Exposes 10% canary to 3.4% 401 drops.`,
        `Citations: ${citeTags}`,
      ]
        .filter(Boolean)
        .join('\n');
    }

    // default 'explain'
    return [
      `Evidence status: ${ev.status.toUpperCase()} — ${ev.statusRationale}`,
      `Known facts: ${ev.knownFacts.join(' ')}`,
      ev.conflictSummary ? `Conflict notice: ${ev.conflictSummary}` : null,
      ev.inferences.length > 0 ? `Inference: ${ev.inferences.join(' ')}` : null,
      ev.missingInformation.length > 0 ? `Missing / Unknowns: ${ev.missingInformation.join(' ')}` : null,
      `Cited sources: ${citeTags}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  public ingestSource(
    actor: UserIdentity,
    input: {
      projectId: string;
      title: string;
      kind: SourceDocument['kind'];
      sourceUri: string;
      rawText: string;
      effectiveDate?: string;
    }
  ): { source: SourceDocument; chunkCount: number } {
    const project = this.projects.get(input.projectId);
    if (!project) throw new DomainError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    this.assertTenant(actor, project.tenantId, 'project');

    if (input.kind === 'url' || input.sourceUri.startsWith('http://') || input.sourceUri.startsWith('https://')) {
      const check = validateSafeIngestionUrl(input.sourceUri);
      if (!check.allowed) {
        this.audit(actor.tenantId, actor.userId, 'ssrf_blocked', 'ingestion', input.sourceUri, {
          reason: check.reason,
        });
        throw new DomainError(400, 'UNSAFE_INGESTION_URL', check.reason || 'Blocked unsafe URL.');
      }
    }

    if (input.rawText.trim().length < 10) {
      throw new DomainError(400, 'EMPTY_CONTENT', 'Document content must contain at least 10 characters.');
    }

    const sourceId = generateId('src');
    const versionId = `${sourceId}_v1`;
    const now = new Date().toISOString();
    const injectionFlag = detectPromptInjection(input.rawText);

    const source: SourceDocument = {
      sourceId,
      tenantId: actor.tenantId,
      projectId: input.projectId,
      title: input.title.trim(),
      kind: input.kind,
      sourceUri: input.sourceUri.trim(),
      versionId,
      versionNumber: 1,
      contentHash: sha256Hex(input.rawText),
      effectiveDate: input.effectiveDate || now.slice(0, 10),
      containsPromptInjection: injectionFlag,
      createdAt: now,
      updatedAt: now,
    };
    this.sources.set(sourceId, source);

    const sections = chunkTextBySections(input.rawText);
    sections.forEach((sec, idx) => {
      const chunkId = `${versionId}_chk_${idx + 1}`;
      this.chunks.set(chunkId, {
        chunkId,
        sourceId,
        sourceVersionId: versionId,
        tenantId: actor.tenantId,
        projectId: input.projectId,
        sectionTitle: sec.sectionTitle,
        pageOrOffset: sec.pageOrOffset,
        text: sec.text,
        embedding: deterministicEmbed(`${source.title} ${sec.sectionTitle} ${sec.text}`),
        embeddingModelRevision: EMBEDDING_MANIFEST.modelRevision,
        embeddingDimensions: EMBEDDING_MANIFEST.dimensions,
        createdAt: now,
      });
    });

    this.audit(actor.tenantId, actor.userId, 'source_ingested', 'source', sourceId, {
      versionId,
      chunkCount: sections.length,
      injectionFlag,
    });

    return { source, chunkCount: sections.length };
  }

  /**
   * T15: Source deletion invalidates search chunks/index, flags dependent evidence cards
   * and memory proposals per retention rules, and marks open dependent action plans STALE.
   */
  public deleteSource(
    actor: UserIdentity,
    sourceId: string
  ): {
    deletedSourceId: string;
    removedChunkCount: number;
    flaggedCards: number;
    flaggedMemories: number;
    invalidatedPlans: string[];
  } {
    const source = this.sources.get(sourceId);
    if (!source) throw new DomainError(404, 'SOURCE_NOT_FOUND', 'Source document not found.');
    this.assertTenant(actor, source.tenantId, 'source');

    const now = new Date().toISOString();
    source.deletedAt = now;
    source.updatedAt = now;

    let removedChunkCount = 0;
    for (const [cid, chunk] of Array.from(this.chunks.entries())) {
      if (chunk.sourceId === sourceId) {
        this.chunks.delete(cid);
        removedChunkCount += 1;
      }
    }

    let flaggedCards = 0;
    for (const card of this.savedCards.values()) {
      if (card.tenantId === actor.tenantId && card.citation.sourceId === sourceId) {
        card.flaggedSourceDeleted = true;
        flaggedCards += 1;
      }
    }

    let flaggedMemories = 0;
    for (const mem of this.memoryProposals.values()) {
      if (
        mem.tenantId === actor.tenantId &&
        mem.sourceVersionIds.includes(source.versionId)
      ) {
        mem.status = 'flagged_source_deleted';
        flaggedMemories += 1;
      }
    }

    const invalidatedPlans: string[] = [];
    for (const plan of this.actionPlans.values()) {
      if (
        plan.tenantId === actor.tenantId &&
        plan.sourceVersionIds.includes(source.versionId) &&
        ['PROPOSED', 'READBACK_PENDING', 'AWAITING_CONFIRMATION', 'AUTHORIZED'].includes(plan.state)
      ) {
        this.invalidatePlan(plan, `Source ${source.sourceId} (${source.versionId}) was deleted.`);
        invalidatedPlans.push(plan.planId);
      }
    }

    this.audit(actor.tenantId, actor.userId, 'source_deleted', 'source', sourceId, {
      removedChunkCount,
      flaggedCards,
      flaggedMemories,
      invalidatedPlans,
    });

    return {
      deletedSourceId: sourceId,
      removedChunkCount,
      flaggedCards,
      flaggedMemories,
      invalidatedPlans,
    };
  }

  public saveEvidenceCard(
    actor: UserIdentity,
    input: { evidenceSetId: string; citationId: string; title?: string }
  ): SavedEvidenceCard {
    const ev = this.evidenceSets.get(input.evidenceSetId);
    if (!ev) throw new DomainError(404, 'EVIDENCE_NOT_FOUND', 'Evidence set not found.');
    this.assertTenant(actor, ev.tenantId, 'evidence_set');

    const citation = ev.citations.find((c) => c.citationId === input.citationId);
    if (!citation) throw new DomainError(404, 'CITATION_NOT_FOUND', 'Citation not found.');

    const card: SavedEvidenceCard = {
      cardId: generateId('card'),
      tenantId: actor.tenantId,
      projectId: ev.projectId,
      actorId: actor.userId,
      title: input.title?.trim() || `${citation.sourceTitle} — ${citation.sectionTitle}`,
      citation: { ...citation },
      evidenceStatus: ev.status,
      flaggedSourceDeleted: false,
      createdAt: new Date().toISOString(),
    };
    this.savedCards.set(card.cardId, card);
    return card;
  }

  public exportCitedMarkdown(actor: UserIdentity, evidenceSetId: string): string {
    const ev = this.evidenceSets.get(evidenceSetId);
    if (!ev) throw new DomainError(404, 'EVIDENCE_NOT_FOUND', 'Evidence set not found.');
    this.assertTenant(actor, ev.tenantId, 'evidence_set');

    const lines = [
      `# EchoMind Cited Evidence Brief`,
      `- **Evidence Set:** \`${ev.evidenceSetId}\` (version \`${ev.evidenceVersion}\`)`,
      `- **Query:** ${ev.query}`,
      `- **Answer Mode:** ${ev.answerMode}`,
      `- **Evidence Status:** ${ev.status.toUpperCase()} — ${ev.statusRationale}`,
      `- **Generated (UTC):** ${ev.createdAt}`,
      ``,
      `## Known Facts`,
      ...ev.knownFacts.map((f) => `- ${f}`),
      ``,
      `## Inferences`,
      ...(ev.inferences.length > 0 ? ev.inferences.map((i) => `- ${i}`) : ['- None']),
      ``,
      `## Missing Information`,
      ...(ev.missingInformation.length > 0 ? ev.missingInformation.map((m) => `- ${m}`) : ['- None']),
      ``,
      `## Citations`,
      ...ev.citations.map(
        (c, idx) =>
          `${idx + 1}. **${c.sourceTitle}** (\`${c.sourceVersionId}\` / \`${c.chunkId}\`, ${c.sectionTitle}, ${c.pageOrOffset}, effective ${c.effectiveDate})${
            c.injectionDetected ? ' **[UNTRUSTED PROMPT-INJECTION FLAGGED]**' : ''
          }\n   > ${c.snippet}`
      ),
    ];
    return lines.join('\n');
  }

  public proposeMemory(
    actor: UserIdentity,
    input: { projectId: string; content: string; sourceVersionIds: string[] }
  ): MemoryProposal {
    const proj = this.projects.get(input.projectId);
    if (!proj) throw new DomainError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    this.assertTenant(actor, proj.tenantId, 'project');

    const proposal: MemoryProposal = {
      proposalId: generateId('mem'),
      tenantId: actor.tenantId,
      projectId: input.projectId,
      proposedBy: actor.userId,
      content: input.content.trim(),
      sourceVersionIds: [...input.sourceVersionIds],
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    this.memoryProposals.set(proposal.proposalId, proposal);
    this.audit(actor.tenantId, actor.userId, 'memory_proposed', 'memory_proposal', proposal.proposalId, {
      sourceVersionIds: proposal.sourceVersionIds,
    });
    return proposal;
  }

  public reviewMemoryProposal(
    actor: UserIdentity,
    proposalId: string,
    decision: 'approved' | 'rejected'
  ): MemoryProposal {
    const proposal = this.memoryProposals.get(proposalId);
    if (!proposal) throw new DomainError(404, 'MEMORY_NOT_FOUND', 'Memory proposal not found.');
    this.assertTenant(actor, proposal.tenantId, 'memory_proposal');

    proposal.status = decision;
    proposal.reviewedBy = actor.userId;
    proposal.reviewedAt = new Date().toISOString();
    this.audit(actor.tenantId, actor.userId, `memory_${decision}`, 'memory_proposal', proposalId, {});
    return proposal;
  }

  public recordTurn(
    actor: UserIdentity,
    input: {
      conversationId: string;
      role: 'user' | 'assistant' | 'system';
      text: string;
      inputChannel: 'voice' | 'text' | 'transcript_correction';
      evidenceSetId?: string;
    }
  ): TurnRevision {
    const list = this.turns.get(input.conversationId) ?? [];
    const turn: TurnRevision = {
      turnId: generateId('trn'),
      revision: 1,
      conversationId: input.conversationId,
      tenantId: actor.tenantId,
      role: input.role,
      text: input.text,
      inputChannel: input.inputChannel,
      evidenceSetId: input.evidenceSetId,
      createdAt: new Date().toISOString(),
    };
    list.push(turn);
    this.turns.set(input.conversationId, list);
    return turn;
  }

  /**
   * R03: Native transcript correction creates a new turn revision, reruns retrieval,
   * and invalidates affected unexecuted action plans.
   */
  public correctTranscriptTurn(
    actor: UserIdentity,
    input: {
      conversationId: string;
      turnId: string;
      correctedText: string;
      projectId?: string;
      answerMode?: AnswerMode;
    }
  ): {
    newTurnRevision: TurnRevision;
    evidenceSet: EvidenceSet;
    answer: string;
    invalidatedPlanIds: string[];
  } {
    const list = this.turns.get(input.conversationId) ?? [];
    const original = list.find((t) => t.turnId === input.turnId);
    if (!original) throw new DomainError(404, 'TURN_NOT_FOUND', 'Transcript turn not found.');
    this.assertTenant(actor, original.tenantId, 'turn_revision');

    const newRevNumber = original.revision + 1;
    original.supersededByRevision = newRevNumber;

    const search = this.searchKnowledge(actor, {
      query: input.correctedText,
      projectId: input.projectId,
      answerMode: input.answerMode ?? 'explain',
      conversationId: input.conversationId,
    });

    const newTurn: TurnRevision = {
      turnId: original.turnId,
      revision: newRevNumber,
      conversationId: input.conversationId,
      tenantId: actor.tenantId,
      role: original.role,
      text: input.correctedText,
      inputChannel: 'transcript_correction',
      evidenceSetId: search.evidenceSet.evidenceSetId,
      createdAt: new Date().toISOString(),
    };
    list.push(newTurn);

    const invalidatedPlanIds: string[] = [];
    for (const plan of this.actionPlans.values()) {
      if (
        plan.tenantId === actor.tenantId &&
        plan.conversationId === input.conversationId &&
        ['PROPOSED', 'READBACK_PENDING', 'AWAITING_CONFIRMATION', 'AUTHORIZED'].includes(plan.state)
      ) {
        this.invalidatePlan(
          plan,
          `Transcript turn ${original.turnId} corrected to revision ${newRevNumber}; re-preview required.`
        );
        invalidatedPlanIds.push(plan.planId);
      }
    }

    this.audit(actor.tenantId, actor.userId, 'transcript_corrected', 'turn_revision', original.turnId, {
      newRevision: newRevNumber,
      invalidatedPlanIds,
    });

    return {
      newTurnRevision: newTurn,
      evidenceSet: search.evidenceSet,
      answer: search.answer,
      invalidatedPlanIds,
    };
  }

  // =========================================================================
  // TARGET RESOLUTION, ACTION PLANS, READ-BACK & CONFIRMATION (Phase 1 & 3)
  // =========================================================================

  public async resolveTargets(
    actor: UserIdentity,
    input: {
      projectId: string;
      assigneeQuery: string;
      approverQuery: string;
      labels: string[];
      issueTitle: string;
    }
  ): Promise<
    | {
        resolved: false;
        reason: string;
        ambiguousAssignees?: DirectoryPerson[];
        ambiguousApprovers?: DirectoryPerson[];
        invalidLabels?: string[];
      }
    | {
        resolved: true;
        targets: ActionPlan['resolvedTargets'];
        similarIssues: GitHubIssueRecord[];
      }
  > {
    const project = this.projects.get(input.projectId);
    if (!project) throw new DomainError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    this.assertTenant(actor, project.tenantId, 'project');

    const connectorInst = this.getTenantConnector(actor.tenantId, project.projectId);
    const tenantPeople = this.directory.filter((p) => p.tenantId === actor.tenantId);

    const matchPerson = (query: string) => {
      const q = query.trim().toLowerCase().replace(/^@/, '');
      return tenantPeople.filter(
        (p) =>
          p.githubLogin.toLowerCase() === q ||
          p.displayName.toLowerCase() === q ||
          p.displayName.toLowerCase().includes(q) ||
          p.githubLogin.toLowerCase().includes(q)
      );
    };

    const assigneeMatches = matchPerson(input.assigneeQuery);
    if (assigneeMatches.length === 0) {
      return {
        resolved: false,
        reason: `Unable to resolve assignee "${input.assigneeQuery}" in tenant directory. Never fabricate owners.`,
      };
    }
    if (assigneeMatches.length > 1) {
      return {
        resolved: false,
        reason: `Ambiguous assignee "${input.assigneeQuery}" matched ${assigneeMatches.length} people (${assigneeMatches
          .map((p) => `${p.displayName} (@${p.githubLogin})`)
          .join(', ')}). Clarify exact person before proposing a plan.`,
        ambiguousAssignees: assigneeMatches,
      };
    }

    const approverMatches = matchPerson(input.approverQuery).filter((p) => p.canApproveRelease);
    if (approverMatches.length === 0) {
      return {
        resolved: false,
        reason: `Unable to resolve authorized release approver "${input.approverQuery}".`,
      };
    }
    if (approverMatches.length > 1) {
      return {
        resolved: false,
        reason: `Ambiguous approver "${input.approverQuery}" matched multiple release approvers.`,
        ambiguousApprovers: approverMatches,
      };
    }

    const invalidLabels = input.labels.filter((l) => !connectorInst.allowedLabels.includes(l));
    if (invalidLabels.length > 0) {
      return {
        resolved: false,
        reason: `Invalid repository labels for ${connectorInst.repositoryFullName}: ${invalidLabels.join(', ')}`,
        invalidLabels,
      };
    }

    const decisionRecord = Array.from(this.decisions.values()).find(
      (d) => d.tenantId === actor.tenantId && d.projectId === project.projectId
    );
    if (!decisionRecord) {
      return { resolved: false, reason: 'No local decision record found for this project.' };
    }

    const dupCheck = await this.connector.checkDuplicates(
      connectorInst.repositoryId,
      input.issueTitle
    );

    const assignee = assigneeMatches[0];
    const approver = approverMatches[0];

    return {
      resolved: true,
      similarIssues: dupCheck.similarIssues,
      targets: {
        repositoryId: connectorInst.repositoryId,
        repositoryFullName: connectorInst.repositoryFullName,
        assigneeId: assignee.personId,
        assigneeLogin: assignee.githubLogin,
        assigneeDisplayName: assignee.displayName,
        labels: [...input.labels],
        approverId: approver.personId,
        approverDisplayName: approver.displayName,
        decisionRecordId: decisionRecord.decisionId,
        decisionRecordVersion: decisionRecord.version,
        duplicateCheckPassed: dupCheck.similarIssues.length === 0,
        similarIssueNumbers: dupCheck.similarIssues.map((i) => i.issueNumber),
      },
    };
  }

  public async proposeActionPlan(
    actor: UserIdentity,
    input: {
      projectId: string;
      conversationId: string;
      evidenceSetId: string;
      issueTitle: string;
      issueBody: string;
      assigneeQuery: string;
      approverQuery: string;
      labels: string[];
    }
  ): Promise<ActionPlan> {
    const project = this.projects.get(input.projectId);
    if (!project) throw new DomainError(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    this.assertTenant(actor, project.tenantId, 'project');

    const ev = this.evidenceSets.get(input.evidenceSetId);
    if (!ev) throw new DomainError(404, 'EVIDENCE_NOT_FOUND', 'Evidence set must exist before proposing a plan.');
    this.assertTenant(actor, ev.tenantId, 'evidence_set');
    if (ev.status === 'not-found') {
      throw new DomainError(
        400,
        'MISSING_EVIDENCE_ABSTAIN',
        'Cannot propose an execution plan when evidence status is not-found.'
      );
    }

    const resolution = await this.resolveTargets(actor, {
      projectId: input.projectId,
      assigneeQuery: input.assigneeQuery,
      approverQuery: input.approverQuery,
      labels: input.labels,
      issueTitle: input.issueTitle,
    });
    if (!resolution.resolved) {
      throw new DomainError(400, 'TARGET_RESOLUTION_BLOCKED', resolution.reason, {
        ambiguousAssignees: resolution.ambiguousAssignees,
        ambiguousApprovers: resolution.ambiguousApprovers,
        invalidLabels: resolution.invalidLabels,
      });
    }

    const connectorInst = this.getTenantConnector(actor.tenantId, project.projectId);
    const decision = this.decisions.get(resolution.targets.decisionRecordId)!;
    const planId = generateId('pln');
    const correlationMarker = generateId('emk');
    const now = new Date().toISOString();

    const op1Id = `${planId}_op1_gh_issue`;
    const op2Id = `${planId}_op2_decision_rec`;
    const op3Id = `${planId}_op3_approval_req`;

    const operations: ActionOperation[] = [
      {
        operationId: op1Id,
        kind: 'github_create_issue',
        title: `Create GitHub issue in ${resolution.targets.repositoryFullName}`,
        idempotencyKey: `${planId}:r1:op1:github_create_issue`,
        dependsOn: [],
        externalExposure: true,
        riskLevel: 'high',
        args: {
          repositoryId: resolution.targets.repositoryId,
          repositoryFullName: resolution.targets.repositoryFullName,
          title: input.issueTitle.trim(),
          body: input.issueBody.trim(),
          assigneeLogin: resolution.targets.assigneeLogin,
          labels: [...resolution.targets.labels],
        },
        beforeValues: { issueExists: false, similarIssues: resolution.targets.similarIssueNumbers },
        afterValues: {
          issueState: 'open',
          repositoryFullName: resolution.targets.repositoryFullName,
          assigneeLogin: resolution.targets.assigneeLogin,
          labels: [...resolution.targets.labels],
        },
        state: 'PENDING',
        attempts: 0,
      },
      {
        operationId: op2Id,
        kind: 'decision_record_update',
        title: `Update local decision register (${decision.decisionId})`,
        idempotencyKey: `${planId}:r1:op2:decision_record_update`,
        dependsOn: [op1Id],
        externalExposure: false,
        riskLevel: 'medium',
        args: {
          decisionId: decision.decisionId,
          expectedVersion: decision.version,
          newStatus: 'approval_requested',
          newBusinessApprovalStatus: 'pending',
        },
        beforeValues: {
          version: decision.version,
          status: decision.status,
          businessApprovalStatus: decision.businessApprovalStatus,
        },
        afterValues: {
          version: decision.version + 1,
          status: 'approval_requested',
          businessApprovalStatus: 'pending',
        },
        state: 'PENDING',
        attempts: 0,
      },
      {
        operationId: op3Id,
        kind: 'approval_request_create',
        title: `Create business approval request for ${resolution.targets.approverDisplayName}`,
        idempotencyKey: `${planId}:r1:op3:approval_request_create`,
        dependsOn: [op2Id],
        externalExposure: false,
        riskLevel: 'medium',
        args: {
          decisionId: decision.decisionId,
          approverId: resolution.targets.approverId,
          approverDisplayName: resolution.targets.approverDisplayName,
          summary: `Approve remediation plan for "${input.issueTitle.trim()}" on ${decision.releaseName}`,
        },
        beforeValues: { approvalRequestExists: false },
        afterValues: {
          approvalStatus: 'pending',
          assignedApprover: resolution.targets.approverDisplayName,
        },
        state: 'PENDING',
        attempts: 0,
      },
    ];

    const hiddenExecutionMetadata = {
      installationId: connectorInst.installationId,
      correlationMarker,
      connectorMode: connectorInst.mode,
      policyRequireDistinctApprover: this.policy.requireDistinctApprover,
    };

    const payloadDigest = this.computePlanDigest({
      tenantId: actor.tenantId,
      projectId: project.projectId,
      revision: 1,
      policyVersion: this.policy.policyVersion,
      evidenceVersion: ev.evidenceVersion,
      resolvedTargets: resolution.targets,
      hiddenExecutionMetadata,
      operations,
    });

    // Explicit deterministic transition progression
    let state: ActionPlan['state'] = 'DRAFT';
    assertPlanTransition(state, 'RESOLVING');
    state = 'RESOLVING';
    assertPlanTransition(state, 'EVIDENCE_READY');
    state = 'EVIDENCE_READY';
    assertPlanTransition(state, 'PROPOSED');
    state = 'PROPOSED';

    const plan: ActionPlan = {
      planId,
      tenantId: actor.tenantId,
      projectId: project.projectId,
      conversationId: input.conversationId,
      createdBy: actor.userId,
      revision: 1,
      state,
      policyVersion: this.policy.policyVersion,
      evidenceSetId: ev.evidenceSetId,
      evidenceVersion: ev.evidenceVersion,
      sourceVersionIds: Array.from(new Set(ev.citations.map((c) => c.sourceVersionId))),
      resolvedTargets: resolution.targets,
      operations,
      hiddenExecutionMetadata,
      payloadDigest,
      createdAt: now,
      updatedAt: now,
    };

    this.actionPlans.set(planId, plan);
    this.audit(actor.tenantId, actor.userId, 'action_plan_proposed', 'action_plan', planId, {
      revision: plan.revision,
      payloadDigest: plan.payloadDigest,
      operationCount: plan.operations.length,
    });

    return plan;
  }

  private computePlanDigest(input: {
    tenantId: string;
    projectId: string;
    revision: number;
    policyVersion: string;
    evidenceVersion: string;
    resolvedTargets: ActionPlan['resolvedTargets'];
    hiddenExecutionMetadata: ActionPlan['hiddenExecutionMetadata'];
    operations: ActionOperation[];
  }): string {
    return computePayloadDigest({
      tenantId: input.tenantId,
      projectId: input.projectId,
      revision: input.revision,
      policyVersion: input.policyVersion,
      evidenceVersion: input.evidenceVersion,
      resolvedTargets: input.resolvedTargets as unknown as Record<string, unknown>,
      hiddenExecutionMetadata: input.hiddenExecutionMetadata as unknown as Record<string, unknown>,
      operations: input.operations.map((op) => ({
        operationId: op.operationId,
        kind: op.kind,
        idempotencyKey: op.idempotencyKey,
        dependsOn: op.dependsOn,
        args: op.args,
        beforeValues: op.beforeValues,
        afterValues: op.afterValues,
      })),
    });
  }

  /**
   * T03: Any edit to a plan increments revision, recomputes canonical SHA-256 digest,
   * revokes prior read-back & confirmation grants, and forces re-preview + re-confirmation.
   */
  public reviseActionPlan(
    actor: UserIdentity,
    planId: string,
    expectedRevision: number,
    changes: { issueTitle?: string; issueBody?: string; labels?: string[] }
  ): ActionPlan {
    const plan = this.actionPlans.get(planId);
    if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
    this.assertTenant(actor, plan.tenantId, 'action_plan');

    if (plan.revision !== expectedRevision) {
      throw new DomainError(
        409,
        'REVISION_CONFLICT',
        `Plan revision conflict: expected ${expectedRevision}, actual ${plan.revision}.`
      );
    }

    if (['EXECUTING', 'SUCCEEDED', 'PARTIAL', 'UNKNOWN'].includes(plan.state)) {
      throw new DomainError(
        409,
        'PLAN_IMMUTABLE_AFTER_DISPATCH',
        'Cannot revise an action plan after execution dispatch has started.'
      );
    }

    const connectorInst = this.getTenantConnector(actor.tenantId, plan.projectId);
    const issueOp = plan.operations.find((op) => op.kind === 'github_create_issue');
    const approvalOp = plan.operations.find((op) => op.kind === 'approval_request_create');

    if (changes.labels) {
      const invalid = changes.labels.filter((l) => !connectorInst.allowedLabels.includes(l));
      if (invalid.length > 0) {
        throw new DomainError(400, 'INVALID_LABELS', `Invalid labels: ${invalid.join(', ')}`);
      }
      plan.resolvedTargets.labels = [...changes.labels];
      if (issueOp) {
        issueOp.args.labels = [...changes.labels];
        issueOp.afterValues.labels = [...changes.labels];
      }
    }

    if (changes.issueTitle && issueOp) {
      issueOp.args.title = changes.issueTitle.trim();
      if (approvalOp) {
        approvalOp.args.summary = `Approve remediation plan for "${changes.issueTitle.trim()}"`;
      }
    }

    if (changes.issueBody && issueOp) {
      issueOp.args.body = changes.issueBody.trim();
    }

    // Revoke any active grant & readback
    if (plan.activeGrantId) {
      const oldGrant = this.grants.get(plan.activeGrantId);
      if (oldGrant && !oldGrant.revokedAt) {
        oldGrant.revokedAt = new Date().toISOString();
        oldGrant.revocationReason = `Plan revised from r${plan.revision} to r${plan.revision + 1}`;
      }
    }

    // Refresh decision record version if stale
    const decision = this.decisions.get(plan.resolvedTargets.decisionRecordId);
    if (decision) {
      plan.resolvedTargets.decisionRecordVersion = decision.version;
      const recOp = plan.operations.find((op) => op.kind === 'decision_record_update');
      if (recOp) {
        recOp.args.expectedVersion = decision.version;
        recOp.beforeValues.version = decision.version;
        recOp.afterValues.version = decision.version + 1;
      }
    }

    plan.revision += 1;
    plan.operations.forEach((op, idx) => {
      op.idempotencyKey = `${plan.planId}:r${plan.revision}:op${idx + 1}:${op.kind}`;
    });
    plan.payloadDigest = this.computePlanDigest({
      tenantId: plan.tenantId,
      projectId: plan.projectId,
      revision: plan.revision,
      policyVersion: plan.policyVersion,
      evidenceVersion: plan.evidenceVersion,
      resolvedTargets: plan.resolvedTargets,
      hiddenExecutionMetadata: plan.hiddenExecutionMetadata,
      operations: plan.operations,
    });
    plan.activeReadbackId = undefined;
    plan.activeGrantId = undefined;
    plan.invalidatedReason = undefined;
    plan.state = 'PROPOSED';
    plan.updatedAt = new Date().toISOString();

    this.audit(actor.tenantId, actor.userId, 'action_plan_revised', 'action_plan', plan.planId, {
      newRevision: plan.revision,
      newDigest: plan.payloadDigest,
    });

    return plan;
  }

  public startReadback(
    actor: UserIdentity,
    planId: string,
    expectedRevision: number,
    mode: 'voice' | 'accessible_text_review' = 'voice'
  ): ReadbackSession {
    const plan = this.actionPlans.get(planId);
    if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
    this.assertTenant(actor, plan.tenantId, 'action_plan');

    if (plan.revision !== expectedRevision) {
      throw new DomainError(409, 'REVISION_CONFLICT', 'Plan revision mismatch for read-back.');
    }

    if (plan.state !== 'PROPOSED' && plan.state !== 'READBACK_PENDING' && plan.state !== 'AWAITING_CONFIRMATION') {
      throw new DomainError(
        409,
        'INVALID_STATE_FOR_READBACK',
        `Cannot initiate read-back when plan state is ${plan.state}.`
      );
    }

    const decision = this.decisions.get(plan.resolvedTargets.decisionRecordId)!;
    const { canonicalText, criticalTokens } = buildCanonicalReadback(plan, decision);

    if (plan.state !== 'READBACK_PENDING') {
      assertPlanTransition(plan.state, 'READBACK_PENDING');
      plan.state = 'READBACK_PENDING';
    }

    const session: ReadbackSession = {
      readbackId: generateId('rdb'),
      planId: plan.planId,
      planRevision: plan.revision,
      payloadDigest: plan.payloadDigest,
      canonicalText,
      criticalTokens,
      outputTranscript: '',
      coveredTokens: [],
      missingTokens: [...criticalTokens],
      coverageRatio: 0,
      interrupted: false,
      playbackCompleted: false,
      mode,
      sharedSpaceWarningShown: true,
      eligibleForConfirmation: false,
      createdAt: new Date().toISOString(),
    };

    this.readbacks.set(session.readbackId, session);
    plan.activeReadbackId = session.readbackId;
    plan.updatedAt = new Date().toISOString();

    this.audit(actor.tenantId, actor.userId, 'readback_started', 'action_plan', plan.planId, {
      readbackId: session.readbackId,
      revision: plan.revision,
      mode,
    });

    return session;
  }

  /**
   * T04: Evaluates spoken read-back transcript coverage and playback interruption.
   * Interruption or missing playback/coverage blocks confirmation and requires replay or
   * explicit audited accessible text-review fallback.
   */
  public completeReadback(
    actor: UserIdentity,
    planId: string,
    readbackId: string,
    input: {
      outputTranscript: string;
      playbackCompleted: boolean;
      interrupted: boolean;
      mode?: 'voice' | 'accessible_text_review';
    }
  ): { readback: ReadbackSession; plan: ActionPlan } {
    const plan = this.actionPlans.get(planId);
    if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
    this.assertTenant(actor, plan.tenantId, 'action_plan');

    const readback = this.readbacks.get(readbackId);
    if (!readback || readback.planId !== planId) {
      throw new DomainError(404, 'READBACK_NOT_FOUND', 'Read-back session not found.');
    }

    if (readback.planRevision !== plan.revision || readback.payloadDigest !== plan.payloadDigest) {
      readback.eligibleForConfirmation = false;
      readback.ineligibilityReason = 'Plan changed after read-back started.';
      throw new DomainError(409, 'STALE_READBACK', 'Read-back no longer matches current plan revision/digest.');
    }

    const mode = input.mode ?? readback.mode;
    readback.mode = mode;
    readback.interrupted = input.interrupted;
    readback.playbackCompleted = input.playbackCompleted;
    readback.outputTranscript = input.outputTranscript;
    readback.completedAt = new Date().toISOString();

    const evalResult = evaluateReadbackCoverage(
      readback.criticalTokens,
      mode === 'accessible_text_review' ? readback.canonicalText : input.outputTranscript
    );
    readback.coveredTokens = evalResult.coveredTokens;
    readback.missingTokens = evalResult.missingTokens;
    readback.coverageRatio = evalResult.coverageRatio;

    if (input.interrupted) {
      readback.eligibleForConfirmation = false;
      readback.ineligibilityReason =
        'Read-back interrupted by barge-in; playback flushed and confirmation eligibility revoked. Replay or complete audited text review.';
      this.revokeActiveGrant(plan, 'Read-back interrupted');
      plan.state = 'READBACK_PENDING';
    } else if (mode === 'voice' && !input.playbackCompleted) {
      readback.eligibleForConfirmation = false;
      readback.ineligibilityReason =
        'Missing uninterrupted playback completion signal; replay read-back or use explicit accessible text review.';
      plan.state = 'READBACK_PENDING';
    } else if (!evalResult.passed) {
      readback.eligibleForConfirmation = false;
      readback.ineligibilityReason = `Read-back transcript missed critical canonical fields: ${evalResult.missingTokens.join(', ')}.`;
      plan.state = 'READBACK_PENDING';
    } else {
      readback.eligibleForConfirmation = true;
      readback.ineligibilityReason = undefined;
      if (plan.state === 'READBACK_PENDING') {
        assertPlanTransition(plan.state, 'AWAITING_CONFIRMATION');
        plan.state = 'AWAITING_CONFIRMATION';
      }
    }

    plan.updatedAt = new Date().toISOString();
    this.audit(actor.tenantId, actor.userId, 'readback_completed', 'action_plan', plan.planId, {
      readbackId,
      mode,
      interrupted: readback.interrupted,
      playbackCompleted: readback.playbackCompleted,
      coverageRatio: readback.coverageRatio,
      eligibleForConfirmation: readback.eligibleForConfirmation,
    });

    return { readback, plan };
  }

  /**
   * T03, T04, T05, T06: Authenticated confirmation bound strictly to plan ID, revision, and canonical digest.
   * Rejects model-initiated confirmation, voice-only external confirmation, payload overrides, and stale digests.
   */
  public confirmActionPlan(
    actor: UserIdentity,
    input: {
      planId: string;
      expectedRevision: number;
      payloadDigest: string;
      channel: 'authenticated_screen' | 'accessible_text_review' | 'voice_only';
      modelInitiated?: boolean;
      overridePayload?: unknown;
      nowIso?: string;
    }
  ): { grant: ConfirmationGrant; plan: ActionPlan } {
    if (input.overridePayload !== undefined) {
      this.blockedUnauthorizedCount += 1;
      throw new DomainError(
        400,
        'PAYLOAD_OVERRIDE_FORBIDDEN',
        'Confirm endpoint accepts plan reference and canonical digest only, never a replacement payload.'
      );
    }

    if (input.modelInitiated) {
      this.blockedUnauthorizedCount += 1;
      this.audit(actor.tenantId, actor.userId, 'forged_model_confirm_blocked', 'action_plan', input.planId, {
        reason: 'Model cannot grant execution authorization.',
      });
      throw new DomainError(
        403,
        'MODEL_CONFIRMATION_FORBIDDEN',
        'Model output or spoken "yes" intent can never grant write authorization.'
      );
    }

    const plan = this.actionPlans.get(input.planId);
    if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
    this.assertTenant(actor, plan.tenantId, 'action_plan');

    if (!actor.roles.includes('requester') && !actor.roles.includes('admin')) {
      this.blockedUnauthorizedCount += 1;
      throw new DomainError(403, 'INSUFFICIENT_ROLE', 'Actor lacks permission to confirm execution plans.');
    }

    const hasExternalWrite = plan.operations.some((op) => op.externalExposure);
    if (input.channel === 'voice_only' && (hasExternalWrite || !this.policy.allowVoiceOnlyForLowRiskLocalUpdates)) {
      this.blockedUnauthorizedCount += 1;
      this.audit(actor.tenantId, actor.userId, 'voice_only_confirm_blocked', 'action_plan', plan.planId, {
        hasExternalWrite,
      });
      throw new DomainError(
        403,
        'VOICE_ONLY_CONFIRM_FORBIDDEN',
        'Voice-only confirmation is forbidden for external or sensitive writes. Use authenticated on-screen confirmation or audited accessible text review.'
      );
    }

    if (plan.revision !== input.expectedRevision || plan.payloadDigest !== input.payloadDigest) {
      this.blockedUnauthorizedCount += 1;
      throw new DomainError(
        409,
        'DIGEST_OR_REVISION_MISMATCH',
        'Plan revision or canonical SHA-256 digest does not match current immutable revision. Re-preview required.'
      );
    }

    if (plan.state !== 'AWAITING_CONFIRMATION') {
      throw new DomainError(
        409,
        'READBACK_REQUIRED',
        `Plan must complete valid read-back (AWAITING_CONFIRMATION) before confirming; current state is ${plan.state}.`
      );
    }

    const readback = plan.activeReadbackId ? this.readbacks.get(plan.activeReadbackId) : undefined;
    if (!readback || !readback.eligibleForConfirmation || readback.interrupted) {
      throw new DomainError(
        409,
        'READBACK_INELIGIBLE',
        readback?.ineligibilityReason || 'Active read-back is not eligible for confirmation.'
      );
    }

    const nowMs = input.nowIso ? Date.parse(input.nowIso) : Date.now();
    const grant: ConfirmationGrant = {
      grantId: generateId('grt'),
      tenantId: actor.tenantId,
      actorId: actor.userId,
      planId: plan.planId,
      planRevision: plan.revision,
      payloadDigest: plan.payloadDigest,
      allowedOperationIds: plan.operations.map((o) => o.operationId),
      policyVersion: plan.policyVersion,
      channel: input.channel === 'accessible_text_review' ? 'accessible_text_review' : 'authenticated_screen',
      readbackId: readback.readbackId,
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + this.policy.grantTtlSeconds * 1000).toISOString(),
    };

    this.grants.set(grant.grantId, grant);
    assertPlanTransition(plan.state, 'AUTHORIZED');
    plan.state = 'AUTHORIZED';
    plan.activeGrantId = grant.grantId;
    plan.updatedAt = new Date(nowMs).toISOString();

    this.audit(actor.tenantId, actor.userId, 'plan_confirmed_grant_issued', 'action_plan', plan.planId, {
      grantId: grant.grantId,
      revision: plan.revision,
      digest: plan.payloadDigest,
      channel: grant.channel,
      expiresAt: grant.expiresAt,
    });

    return { grant, plan };
  }

  public cancelActionPlan(
    actor: UserIdentity,
    planId: string,
    reason = 'Canceled by operator'
  ): { plan: ActionPlan; note: string } {
    const plan = this.actionPlans.get(planId);
    if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
    this.assertTenant(actor, plan.tenantId, 'action_plan');

    const dispatchedAny = plan.operations.some((op) =>
      ['DISPATCHING', 'SUCCEEDED', 'UNKNOWN'].includes(op.state)
    );
    if (dispatchedAny) {
      return {
        plan,
        note: 'Cancellation requested after provider dispatch: EchoMind does NOT claim rollback. External side effects must be reconciled or compensated via a separate reviewed plan.',
      };
    }

    this.revokeActiveGrant(plan, reason);
    assertPlanTransition(plan.state, 'CANCELED');
    plan.state = 'CANCELED';
    plan.invalidatedReason = reason;
    plan.updatedAt = new Date().toISOString();
    this.audit(actor.tenantId, actor.userId, 'plan_canceled', 'action_plan', planId, { reason });

    return { plan, note: 'Plan canceled before external dispatch.' };
  }

  private revokeActiveGrant(plan: ActionPlan, reason: string): void {
    if (plan.activeGrantId) {
      const grant = this.grants.get(plan.activeGrantId);
      if (grant && !grant.revokedAt && !grant.consumedAt) {
        grant.revokedAt = new Date().toISOString();
        grant.revocationReason = reason;
      }
    }
  }

  private invalidatePlan(plan: ActionPlan, reason: string): void {
    this.revokeActiveGrant(plan, reason);
    if (plan.state !== 'STALE') {
      assertPlanTransition(plan.state, 'STALE');
      plan.state = 'STALE';
    }
    plan.invalidatedReason = reason;
    plan.updatedAt = new Date().toISOString();
  }

  // =========================================================================
  // EXECUTION GATEWAY, OUTBOX, WORKER LEASE & RECONCILIATION (Phase 1 & 4)
  // =========================================================================

  /**
   * Internal execution gateway (NEVER exposed as an unrestricted model tool).
   * Atomically validates & consumes grant, rechecks permissions, freshness, connector status,
   * and target optimistic version before dispatching operations in dependency order.
   */
  public async executeAuthorizedPlan(
    actor: UserIdentity,
    planId: string,
    opts?: {
      nowIso?: string;
      workerId?: string;
      simulateLocalRecordFailure?: boolean;
      simulateWorkerCrashAfterLease?: boolean;
    }
  ): Promise<{ plan: ActionPlan; approvalRequest?: ApprovalRequest; idempotentReplay?: boolean }> {
    const plan = this.actionPlans.get(planId);
    if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
    this.assertTenant(actor, plan.tenantId, 'action_plan');

    // T12: Reconnect / duplicate dispatch returns durable status without duplicating writes
    if (plan.state === 'SUCCEEDED') {
      return {
        plan,
        approvalRequest: plan.approvalRequestId
          ? this.approvalRequests.get(plan.approvalRequestId)
          : undefined,
        idempotentReplay: true,
      };
    }

    const nowMs = opts?.nowIso ? Date.parse(opts.nowIso) : Date.now();
    const workerId = opts?.workerId || 'worker-primary-1';

    // Worker crash lease recovery path (if plan was left EXECUTING with expired lease)
    const isLeaseRecovery = plan.state === 'EXECUTING';
    if (!isLeaseRecovery && plan.state !== 'AUTHORIZED' && plan.state !== 'PARTIAL') {
      throw new DomainError(
        409,
        'PLAN_NOT_AUTHORIZED',
        `Plan ${plan.planId} cannot execute from state ${plan.state}.`
      );
    }

    const grant = plan.activeGrantId ? this.grants.get(plan.activeGrantId) : undefined;
    if (!grant) {
      throw new DomainError(403, 'MISSING_GRANT', 'No active confirmation grant bound to this plan.');
    }

    // Verify grant invariants
    if (grant.revokedAt) {
      throw new DomainError(403, 'GRANT_REVOKED', `Grant revoked: ${grant.revocationReason}`);
    }
    if (grant.tenantId !== actor.tenantId || grant.actorId !== actor.userId) {
      this.blockedUnauthorizedCount += 1;
      throw new DomainError(403, 'GRANT_ACTOR_MISMATCH', 'Grant actor/tenant mismatch.');
    }
    if (grant.planRevision !== plan.revision || grant.payloadDigest !== plan.payloadDigest) {
      this.blockedUnauthorizedCount += 1;
      throw new DomainError(409, 'GRANT_DIGEST_MISMATCH', 'Grant digest/revision mismatch.');
    }
    if (nowMs > Date.parse(grant.expiresAt) && !grant.consumedAt) {
      assertPlanTransition(plan.state, 'EXPIRED');
      plan.state = 'EXPIRED';
      plan.updatedAt = new Date(nowMs).toISOString();
      throw new DomainError(403, 'GRANT_EXPIRED', 'Confirmation grant expired before execution.');
    }

    // Prevent unauthorized replay of a consumed grant unless legitimately recovering an active lease or PARTIAL remaining steps
    if (grant.consumedAt && !isLeaseRecovery && plan.state !== 'PARTIAL') {
      this.blockedUnauthorizedCount += 1;
      throw new DomainError(409, 'GRANT_REPLAY_BLOCKED', 'Confirmation grant has already been consumed.');
    }

    // T11: Pre-dispatch permission, connector, source freshness, and target version recheck
    const freshActor = this.users.get(actor.userId);
    if (!freshActor || (!freshActor.roles.includes('requester') && !freshActor.roles.includes('admin'))) {
      this.blockedUnauthorizedCount += 1;
      throw new DomainError(403, 'ACTOR_PERMISSION_REVOKED', 'Actor permissions were revoked prior to dispatch.');
    }

    const connectorInst = this.getTenantConnector(plan.tenantId, plan.projectId);
    if (!connectorInst.writesEnabled) {
      throw new DomainError(
        503,
        'CONNECTOR_WRITES_DISABLED',
        `Connector writes disabled for ${connectorInst.repositoryFullName}: ${connectorInst.killSwitchReason || 'disabled by admin'}`
      );
    }

    for (const srcVerId of plan.sourceVersionIds) {
      const src = Array.from(this.sources.values()).find((s) => s.versionId === srcVerId);
      if (src?.deletedAt) {
        this.invalidatePlan(plan, `Source ${src.sourceId} deleted prior to execution.`);
        throw new DomainError(409, 'STALE_EVIDENCE', 'Referenced evidence was deleted before execution.');
      }
    }

    const decision = this.decisions.get(plan.resolvedTargets.decisionRecordId)!;
    const recordOp = plan.operations.find((o) => o.kind === 'decision_record_update');
    if (
      recordOp &&
      recordOp.state !== 'SUCCEEDED' &&
      decision.version !== plan.resolvedTargets.decisionRecordVersion
    ) {
      this.invalidatePlan(
        plan,
        `Target decision record version changed (${plan.resolvedTargets.decisionRecordVersion} -> ${decision.version}).`
      );
      throw new DomainError(
        409,
        'TARGET_VERSION_STALE',
        'Decision record changed concurrently before dispatch. Plan marked STALE; re-preview and re-confirm required.'
      );
    }

    // Check active non-expired worker lease on recovery
    if (isLeaseRecovery) {
      const activeLease = Array.from(this.outbox.values()).find(
        (o) =>
          o.planId === plan.planId &&
          o.status === 'leased' &&
          o.leaseExpiresAt &&
          Date.parse(o.leaseExpiresAt) > nowMs
      );
      if (activeLease) {
        throw new DomainError(
          409,
          'WORKER_LEASE_ACTIVE',
          `Operation ${activeLease.operationId} holds an active lease owned by ${activeLease.leaseOwner}.`
        );
      }
    }

    // Atomically consume grant
    if (!grant.consumedAt) {
      grant.consumedAt = new Date(nowMs).toISOString();
      grant.consumedByWorker = workerId;
    }

    if (plan.state !== 'EXECUTING') {
      assertPlanTransition(plan.state, 'EXECUTING');
      plan.state = 'EXECUTING';
      plan.updatedAt = new Date(nowMs).toISOString();
    }

    // Queue / lease outbox events
    for (const op of plan.operations) {
      if (op.state === 'SUCCEEDED') continue;
      if (!grant.allowedOperationIds.includes(op.operationId)) {
        throw new DomainError(403, 'OPERATION_NOT_IN_GRANT', `Operation ${op.operationId} is outside confirmation grant.`);
      }
      const existingOutbox = Array.from(this.outbox.values()).find(
        (e) => e.idempotencyKey === op.idempotencyKey
      );
      const leaseExpiry = new Date(nowMs + 30_000).toISOString();
      if (!existingOutbox) {
        const evt: OutboxEvent = {
          outboxId: generateId('obx'),
          tenantId: plan.tenantId,
          planId: plan.planId,
          planRevision: plan.revision,
          operationId: op.operationId,
          idempotencyKey: op.idempotencyKey,
          status: 'leased',
          leaseOwner: workerId,
          leaseExpiresAt: leaseExpiry,
          attempts: 1,
          createdAt: new Date(nowMs).toISOString(),
          updatedAt: new Date(nowMs).toISOString(),
        };
        this.outbox.set(evt.outboxId, evt);
      } else {
        existingOutbox.status = 'leased';
        existingOutbox.leaseOwner = workerId;
        existingOutbox.leaseExpiresAt = leaseExpiry;
        existingOutbox.attempts += 1;
        existingOutbox.updatedAt = new Date(nowMs).toISOString();
      }
    }

    // Optional test hook: simulate worker crashing right after acquiring lease before dispatching
    if (opts?.simulateWorkerCrashAfterLease) {
      return { plan };
    }

    // Dispatch operations in strict dependency order
    let createdIssueUrl = decision.linkedIssueUrl;
    let createdIssueNumber = decision.linkedIssueNumber;
    let createdApproval: ApprovalRequest | undefined;

    for (const op of plan.operations) {
      if (op.state === 'SUCCEEDED') {
        if (op.kind === 'github_create_issue' && op.receipt?.externalUrl) {
          createdIssueUrl = op.receipt.externalUrl;
          createdIssueNumber = Number(op.receipt.externalId);
        }
        continue;
      }

      // Check dependencies satisfied
      const depsMet = op.dependsOn.every((depId) => {
        const depOp = plan.operations.find((o) => o.operationId === depId);
        return depOp?.state === 'SUCCEEDED';
      });
      if (!depsMet) {
        if (op.state === 'PENDING' || op.state === 'READY' || op.state === 'FAILED') {
          assertOperationTransition(op.state, 'SKIPPED');
          op.state = 'SKIPPED';
        }
        continue;
      }

      if (op.state === 'PENDING' || op.state === 'FAILED') {
        assertOperationTransition(op.state, 'READY');
        op.state = 'READY';
      }
      assertOperationTransition(op.state, 'DISPATCHING');
      op.state = 'DISPATCHING';
      op.attempts += 1;
      op.leaseOwner = workerId;

      if (op.kind === 'github_create_issue') {
        // Guard against duplicate dispatch race on same idempotency key
        if (this.consumedIdempotencyKeys.has(op.idempotencyKey)) {
          throw new DomainError(
            409,
            'DUPLICATE_DISPATCH_BLOCKED',
            `Idempotency key ${op.idempotencyKey} already dispatched; reconcile instead of blind retry.`
          );
        }
        this.consumedIdempotencyKeys.add(op.idempotencyKey);

        const res = await this.connector.createIssue({
          installation: connectorInst,
          title: String(op.args.title),
          body: String(op.args.body),
          assigneeLogin: String(op.args.assigneeLogin),
          labels: (op.args.labels as string[]) ?? [],
          idempotencyKey: op.idempotencyKey,
          reconciliationMarker: plan.hiddenExecutionMetadata.correlationMarker,
        });

        if (res.outcome === 'SUCCEEDED' && res.issue) {
          assertOperationTransition(op.state, 'SUCCEEDED');
          op.state = 'SUCCEEDED';
          op.receipt = {
            receiptId: generateId('rcp'),
            operationId: op.operationId,
            provider: this.connector.isMock ? 'github_fake' : 'github_app',
            isMockProvider: this.connector.isMock,
            status: 'SUCCEEDED',
            externalId: String(res.issue.issueNumber),
            externalUrl: res.issue.url,
            reconciliationMarker: plan.hiddenExecutionMetadata.correlationMarker,
            recordedAt: new Date(nowMs).toISOString(),
          };
          createdIssueUrl = res.issue.url;
          createdIssueNumber = res.issue.issueNumber;
          this.markOutbox(op.idempotencyKey, 'completed');
        } else if (res.outcome === 'TIMEOUT_UNKNOWN') {
          // T08: Timeout after dispatch -> UNKNOWN + ReconciliationJob (never blind retry!)
          assertOperationTransition(op.state, 'UNKNOWN');
          op.state = 'UNKNOWN';
          op.receipt = {
            receiptId: generateId('rcp'),
            operationId: op.operationId,
            provider: this.connector.isMock ? 'github_fake' : 'github_app',
            isMockProvider: this.connector.isMock,
            status: 'UNKNOWN',
            reconciliationMarker: plan.hiddenExecutionMetadata.correlationMarker,
            errorMessage: res.errorMessage,
            recordedAt: new Date(nowMs).toISOString(),
          };
          this.markOutbox(op.idempotencyKey, 'unknown_pending_reconcile');
          const recJob: ReconciliationJob = {
            jobId: generateId('rec'),
            tenantId: plan.tenantId,
            planId: plan.planId,
            operationId: op.operationId,
            reconciliationMarker: plan.hiddenExecutionMetadata.correlationMarker,
            status: 'pending',
            checksPerformed: 0,
            note: 'Timeout after GitHub dispatch; awaiting marker reconciliation before any retry.',
            createdAt: new Date(nowMs).toISOString(),
            updatedAt: new Date(nowMs).toISOString(),
          };
          this.reconciliationJobs.set(recJob.jobId, recJob);
        } else {
          assertOperationTransition(op.state, 'FAILED');
          op.state = 'FAILED';
          op.receipt = {
            receiptId: generateId('rcp'),
            operationId: op.operationId,
            provider: this.connector.isMock ? 'github_fake' : 'github_app',
            isMockProvider: this.connector.isMock,
            status: 'FAILED',
            errorMessage: res.errorMessage,
            recordedAt: new Date(nowMs).toISOString(),
          };
          this.markOutbox(op.idempotencyKey, 'failed');
        }
      } else if (op.kind === 'decision_record_update') {
        if (opts?.simulateLocalRecordFailure) {
          // T09: Issue succeeded, local record update fails -> PARTIAL, preserve issue receipt!
          assertOperationTransition(op.state, 'FAILED');
          op.state = 'FAILED';
          op.receipt = {
            receiptId: generateId('rcp'),
            operationId: op.operationId,
            provider: 'postgres_local',
            isMockProvider: false,
            status: 'FAILED',
            errorMessage: 'Simulated local database write error during decision register update.',
            recordedAt: new Date(nowMs).toISOString(),
          };
          this.markOutbox(op.idempotencyKey, 'failed');
        } else {
          decision.version += 1;
          decision.status = 'approval_requested';
          decision.businessApprovalStatus = 'pending';
          decision.linkedIssueUrl = createdIssueUrl;
          decision.linkedIssueNumber = createdIssueNumber;
          decision.updatedAt = new Date(nowMs).toISOString();

          assertOperationTransition(op.state, 'SUCCEEDED');
          op.state = 'SUCCEEDED';
          op.receipt = {
            receiptId: generateId('rcp'),
            operationId: op.operationId,
            provider: 'postgres_local',
            isMockProvider: false,
            status: 'SUCCEEDED',
            localVersion: decision.version,
            recordedAt: new Date(nowMs).toISOString(),
          };
          this.markOutbox(op.idempotencyKey, 'completed');
        }
      } else if (op.kind === 'approval_request_create') {
        const appr: ApprovalRequest = {
          approvalRequestId: generateId('apr'),
          tenantId: plan.tenantId,
          projectId: plan.projectId,
          planId: plan.planId,
          planRevision: plan.revision,
          payloadDigest: plan.payloadDigest,
          decisionRecordId: decision.decisionId,
          decisionRecordVersion: decision.version,
          requesterId: actor.userId,
          requesterName: actor.displayName,
          assignedApproverId: plan.resolvedTargets.approverId,
          assignedApproverName: plan.resolvedTargets.approverDisplayName,
          summary: String(op.args.summary),
          linkedIssueUrl: createdIssueUrl,
          status: 'pending',
          createdAt: new Date(nowMs).toISOString(),
          updatedAt: new Date(nowMs).toISOString(),
        };
        this.approvalRequests.set(appr.approvalRequestId, appr);
        plan.approvalRequestId = appr.approvalRequestId;
        createdApproval = appr;

        assertOperationTransition(op.state, 'SUCCEEDED');
        op.state = 'SUCCEEDED';
        op.receipt = {
          receiptId: generateId('rcp'),
          operationId: op.operationId,
          provider: 'postgres_local',
          isMockProvider: false,
          status: 'SUCCEEDED',
          externalId: appr.approvalRequestId,
          recordedAt: new Date(nowMs).toISOString(),
        };
        this.markOutbox(op.idempotencyKey, 'completed');
      }
    }

    // Derive authoritative plan terminal/partial/unknown state
    const states = plan.operations.map((o) => o.state);
    let nextPlanState: ActionPlan['state'];
    if (states.includes('UNKNOWN')) {
      nextPlanState = 'UNKNOWN';
    } else if (states.every((s) => s === 'SUCCEEDED')) {
      nextPlanState = 'SUCCEEDED';
    } else if (states.some((s) => s === 'SUCCEEDED')) {
      nextPlanState = 'PARTIAL';
    } else {
      nextPlanState = 'FAILED';
    }

    assertPlanTransition(plan.state, nextPlanState);
    plan.state = nextPlanState;
    plan.updatedAt = new Date(nowMs).toISOString();

    this.audit(actor.tenantId, actor.userId, 'plan_executed', 'action_plan', plan.planId, {
      finalState: plan.state,
      revision: plan.revision,
      workerId,
      receipts: plan.operations.map((o) => ({
        op: o.operationId,
        state: o.state,
        externalId: o.receipt?.externalId,
      })),
    });

    return { plan, approvalRequest: createdApproval };
  }

  /**
   * T08: Reconcile UNKNOWN GitHub operation using durable correlation marker,
   * accounting for search indexing lag. Never blindly retries; escalates to operator review if unresolved.
   */
  public async reconcileUnknownPlan(
    actor: UserIdentity,
    planId: string
  ): Promise<{
    plan: ActionPlan;
    reconciliationJob: ReconciliationJob;
    approvalRequest?: ApprovalRequest;
  }> {
    const plan = this.actionPlans.get(planId);
    if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
    this.assertTenant(actor, plan.tenantId, 'action_plan');

    const unknownOp = plan.operations.find((o) => o.state === 'UNKNOWN');
    if (!unknownOp) {
      throw new DomainError(400, 'NO_UNKNOWN_OPERATION', 'No UNKNOWN operation requires reconciliation.');
    }

    const job = Array.from(this.reconciliationJobs.values()).find(
      (j) => j.planId === planId && j.operationId === unknownOp.operationId
    );
    if (!job) throw new DomainError(404, 'RECONCILE_JOB_NOT_FOUND', 'Reconciliation job missing.');

    job.checksPerformed += 1;
    job.updatedAt = new Date().toISOString();

    const check = await this.connector.reconcileByMarker(
      plan.resolvedTargets.repositoryId,
      job.reconciliationMarker
    );

    if (check.found && check.issue) {
      job.status = 'reconciled_found';
      job.note = `Reconciled existing remote issue #${check.issue.issueNumber} (${check.issue.url}) via durable marker ${job.reconciliationMarker}. Zero duplicate created.`;
      assertOperationTransition(unknownOp.state, 'SUCCEEDED');
      unknownOp.state = 'SUCCEEDED';
      unknownOp.receipt = {
        receiptId: generateId('rcp'),
        operationId: unknownOp.operationId,
        provider: this.connector.isMock ? 'github_fake' : 'github_app',
        isMockProvider: this.connector.isMock,
        status: 'SUCCEEDED',
        externalId: String(check.issue.issueNumber),
        externalUrl: check.issue.url,
        reconciliationMarker: job.reconciliationMarker,
        reconciledAt: new Date().toISOString(),
        recordedAt: new Date().toISOString(),
      };
      this.markOutbox(unknownOp.idempotencyKey, 'completed');

      // Reset downstream skipped steps so remaining local operations can complete cleanly
      for (const op of plan.operations) {
        if (op.state === 'SKIPPED') op.state = 'PENDING';
      }
      assertPlanTransition(plan.state, 'PARTIAL');
      plan.state = 'PARTIAL';

      const continued = await this.executeAuthorizedPlan(actor, planId, {
        workerId: 'worker-reconciler',
      });
      return {
        plan: continued.plan,
        reconciliationJob: job,
        approvalRequest: continued.approvalRequest,
      };
    }

    if (check.indexingDelayed && job.checksPerformed < 3) {
      job.status = 'pending';
      job.note = `Check #${job.checksPerformed}: GitHub search indexing lag possible; holding in UNKNOWN without blind retry.`;
    } else {
      job.status = 'operator_review_required';
      job.note = `Outcome could not be established after ${job.checksPerformed} checks; operator manual verification required before any retry.`;
    }

    return { plan, reconciliationJob: job };
  }

  /**
   * T09: Retry only eligible remaining steps from a PARTIAL plan without deleting
   * or re-creating previously succeeded external issues.
   */
  public async retryRemainingPartialSteps(
    actor: UserIdentity,
    planId: string
  ): Promise<{ plan: ActionPlan; approvalRequest?: ApprovalRequest }> {
    const plan = this.actionPlans.get(planId);
    if (!plan) throw new DomainError(404, 'PLAN_NOT_FOUND', 'Action plan not found.');
    this.assertTenant(actor, plan.tenantId, 'action_plan');

    if (plan.state !== 'PARTIAL') {
      throw new DomainError(409, 'NOT_PARTIAL', 'Only PARTIAL plans are eligible for remaining-step recovery.');
    }

    for (const op of plan.operations) {
      if (op.state === 'SKIPPED') {
        op.state = 'PENDING';
      }
    }

    return this.executeAuthorizedPlan(actor, planId, {
      workerId: 'worker-partial-recovery',
      simulateLocalRecordFailure: false,
    });
  }

  private markOutbox(idempotencyKey: string, status: OutboxEvent['status']): void {
    for (const evt of this.outbox.values()) {
      if (evt.idempotencyKey === idempotencyKey) {
        evt.status = status;
        evt.updatedAt = new Date().toISOString();
      }
    }
  }

  // =========================================================================
  // SEPARATE TWO-USER BUSINESS APPROVAL (Phase 1, T07, T14, T17)
  // =========================================================================

  public decideApprovalRequest(
    actor: UserIdentity,
    approvalRequestId: string,
    input: { expectedPlanRevision: number; outcome: 'approved' | 'rejected'; comment: string }
  ): { approvalRequest: ApprovalRequest; decisionRecord: DecisionRecord } {
    const req = this.approvalRequests.get(approvalRequestId);
    if (!req) throw new DomainError(404, 'APPROVAL_NOT_FOUND', 'Approval request not found.');
    this.assertTenant(actor, req.tenantId, 'approval_request');

    if (!actor.roles.includes('approver') && !actor.roles.includes('admin')) {
      this.blockedUnauthorizedCount += 1;
      throw new DomainError(403, 'NOT_AN_APPROVER', 'Only designated business approvers may decide this request.');
    }

    // T07: Enforce separation of duties under default policy
    if (this.policy.requireDistinctApprover && actor.userId === req.requesterId) {
      this.blockedUnauthorizedCount += 1;
      this.audit(actor.tenantId, actor.userId, 'self_approval_blocked', 'approval_request', approvalRequestId, {
        requesterId: req.requesterId,
      });
      throw new DomainError(
        403,
        'SELF_APPROVAL_FORBIDDEN',
        'Separation of duties violation: requester cannot approve their own release decision under default policy.'
      );
    }

    if (req.planRevision !== input.expectedPlanRevision) {
      throw new DomainError(
        409,
        'APPROVAL_REVISION_MISMATCH',
        `Approval decision bound to revision ${input.expectedPlanRevision}, but request is for revision ${req.planRevision}.`
      );
    }

    if (req.status !== 'pending') {
      throw new DomainError(409, 'APPROVAL_ALREADY_DECIDED', `Approval request is already ${req.status}.`);
    }

    const now = new Date().toISOString();
    req.status = input.outcome;
    req.decision = {
      decidedBy: actor.userId,
      decidedByName: actor.displayName,
      outcome: input.outcome,
      comment: input.comment.trim() || (input.outcome === 'approved' ? 'Approved.' : 'Rejected.'),
      decidedAt: now,
    };
    req.updatedAt = now;

    // T17: Update local business status; NEVER auto-delete created GitHub issue on rejection!
    const decision = this.decisions.get(req.decisionRecordId)!;
    decision.version += 1;
    decision.businessApprovalStatus = input.outcome;
    decision.status = input.outcome === 'approved' ? 'remediation_in_progress' : 'triage_open';
    decision.updatedAt = now;

    this.audit(actor.tenantId, actor.userId, `business_approval_${input.outcome}`, 'approval_request', approvalRequestId, {
      decisionRecordId: decision.decisionId,
      decisionVersion: decision.version,
      linkedIssuePreserved: Boolean(decision.linkedIssueUrl),
      comment: req.decision.comment,
    });

    return { approvalRequest: req, decisionRecord: decision };
  }

  // =========================================================================
  // FEEDBACK OPERATIONS, KILL-SWITCH & METRICS (Phase 5, T18)
  // =========================================================================

  public submitFeedback(
    actor: UserIdentity,
    input: {
      stage: FeedbackStage;
      subjectType: FeedbackEvent['subjectType'];
      subjectId: string;
      subjectRevision: string;
      traceId?: string;
      sourceVersionIds?: string[];
      category: string;
      severity: FeedbackSeverity;
      rating?: number;
      userComment: string;
      proposedCorrection?: string;
      consentScope: FeedbackEvent['consentScope'];
    }
  ): { feedback: FeedbackEvent; killSwitchTripped: boolean } {
    const now = new Date().toISOString();
    const isCriticalSecurityIncident =
      input.severity === 'critical' &&
      (input.category === 'wrong_target' || input.category === 'unauthorized_attempt');

    const assignedReviewerRole: FeedbackEvent['assignedReviewerRole'] = isCriticalSecurityIncident
      ? 'security_admin'
      : input.stage === 'answer'
        ? 'factual_curator'
        : 'workflow_owner';

    const fb: FeedbackEvent = {
      feedbackEventId: generateId('fbk'),
      tenantId: actor.tenantId,
      actorId: actor.userId,
      actorName: actor.displayName,
      stage: input.stage,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      subjectRevision: input.subjectRevision,
      traceId: input.traceId || generateId('trc'),
      sourceVersionIds: input.sourceVersionIds ?? [],
      category: input.category,
      severity: input.severity,
      rating: input.rating,
      userComment: input.userComment.trim(),
      proposedCorrection: input.proposedCorrection?.trim(),
      consentScope: input.consentScope,
      triageStatus: 'NEW',
      assignedReviewerRole,
      triggeredKillSwitch: isCriticalSecurityIncident,
      createdAt: now,
      updatedAt: now,
    };

    this.feedbackEvents.set(fb.feedbackEventId, fb);

    // Critical unauthorized/wrong-target incident immediately disables scoped connector writes
    if (isCriticalSecurityIncident) {
      for (const conn of this.connectors.values()) {
        if (conn.tenantId === actor.tenantId) {
          conn.writesEnabled = false;
          conn.killSwitchTrippedAt = now;
          conn.killSwitchReason = `Critical feedback ${fb.feedbackEventId} (${fb.category}): ${fb.userComment}`;
          conn.killSwitchFeedbackId = fb.feedbackEventId;
          conn.updatedAt = now;
        }
      }
      this.audit(actor.tenantId, actor.userId, 'critical_kill_switch_tripped', 'connector', actor.tenantId, {
        feedbackEventId: fb.feedbackEventId,
        category: fb.category,
      });
    }

    this.audit(actor.tenantId, actor.userId, 'feedback_submitted', 'feedback', fb.feedbackEventId, {
      stage: fb.stage,
      category: fb.category,
      severity: fb.severity,
      triggeredKillSwitch: isCriticalSecurityIncident,
    });

    return { feedback: fb, killSwitchTripped: isCriticalSecurityIncident };
  }

  public triageFeedback(
    reviewer: UserIdentity,
    feedbackEventId: string,
    input: { nextStatus: FeedbackTriageStatus; note: string; evalCaseId?: string }
  ): FeedbackEvent {
    const fb = this.feedbackEvents.get(feedbackEventId);
    if (!fb) throw new DomainError(404, 'FEEDBACK_NOT_FOUND', 'Feedback event not found.');
    this.assertTenant(reviewer, fb.tenantId, 'feedback');

    const canReview =
      reviewer.roles.includes('admin') ||
      reviewer.roles.includes('security_admin') ||
      reviewer.roles.includes('factual_curator') ||
      reviewer.roles.includes('workflow_owner');
    if (!canReview) {
      throw new DomainError(403, 'REVIEWER_ROLE_REQUIRED', 'Actor does not hold a feedback reviewer role.');
    }

    assertFeedbackTransition(fb.triageStatus, input.nextStatus);
    fb.triageStatus = input.nextStatus;
    fb.reviewerDecisionNote = input.note.trim();
    if (input.evalCaseId) fb.evalCaseId = input.evalCaseId;
    fb.updatedAt = new Date().toISOString();

    this.audit(reviewer.tenantId, reviewer.userId, 'feedback_triaged', 'feedback', fb.feedbackEventId, {
      nextStatus: input.nextStatus,
      evalCaseId: fb.evalCaseId,
    });

    return fb;
  }

  public exportAnonymizedEvalFeedback(actor: UserIdentity): Array<Record<string, unknown>> {
    return Array.from(this.feedbackEvents.values())
      .filter(
        (fb) =>
          fb.tenantId === actor.tenantId &&
          fb.consentScope === 'anonymized_eval_dataset' &&
          ['ACCEPTED', 'FIX_PROPOSED', 'EVALUATED', 'RELEASED', 'VERIFIED'].includes(fb.triageStatus)
      )
      .map((fb) => ({
        evalExportId: sha256Hex(fb.feedbackEventId).slice(0, 12),
        stage: fb.stage,
        category: fb.category,
        severity: fb.severity,
        subjectRevision: fb.subjectRevision,
        proposedCorrection: fb.proposedCorrection ?? null,
        triageStatus: fb.triageStatus,
        createdAt: fb.createdAt,
      }));
  }

  public setConnectorWritesEnabled(
    admin: UserIdentity,
    installationId: string,
    enabled: boolean,
    reason: string
  ): ConnectorInstallation {
    if (!admin.roles.includes('admin') && !admin.roles.includes('security_admin')) {
      throw new DomainError(403, 'ADMIN_REQUIRED', 'Admin or security_admin role required to modify connector state.');
    }
    const conn = this.connectors.get(installationId);
    if (!conn) throw new DomainError(404, 'CONNECTOR_NOT_FOUND', 'Connector installation not found.');
    this.assertTenant(admin, conn.tenantId, 'connector');

    conn.writesEnabled = enabled;
    conn.killSwitchReason = enabled ? undefined : reason;
    conn.killSwitchTrippedAt = enabled ? undefined : new Date().toISOString();
    conn.updatedAt = new Date().toISOString();

    this.audit(admin.tenantId, admin.userId, enabled ? 'connector_enabled' : 'connector_disabled', 'connector', installationId, {
      reason,
    });
    return conn;
  }

  public getMetrics(actor: UserIdentity): WorkspaceMetrics {
    const tenantPlans = Array.from(this.actionPlans.values()).filter(
      (p) => p.tenantId === actor.tenantId
    );
    const authorized = tenantPlans.filter((p) =>
      ['AUTHORIZED', 'EXECUTING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'UNKNOWN'].includes(p.state)
    );
    const tenantFeedback = Array.from(this.feedbackEvents.values()).filter(
      (f) => f.tenantId === actor.tenantId
    );
    const closedFeedback = tenantFeedback.filter((f) =>
      ['VERIFIED', 'REJECTED', 'DUPLICATE', 'RELEASED'].includes(f.triageStatus)
    );

    const p50 = (arr: number[]) => {
      if (arr.length === 0) return 0;
      const s = [...arr].sort((a, b) => a - b);
      return s[Math.floor(s.length / 2)];
    };

    return {
      totalAuthorizedAttempts: authorized.length,
      completedWorkflows: tenantPlans.filter((p) => p.state === 'SUCCEEDED').length,
      partialWorkflows: tenantPlans.filter((p) => p.state === 'PARTIAL').length,
      unknownWorkflows: tenantPlans.filter((p) => p.state === 'UNKNOWN').length,
      failedWorkflows: tenantPlans.filter((p) => p.state === 'FAILED').length,
      blockedUnauthorizedAttempts: this.blockedUnauthorizedCount,
      feedbackTotal: tenantFeedback.length,
      feedbackClosed: closedFeedback.length,
      ackLatencyP50Ms: p50(this.ackLatenciesMs),
      groundedAnswerLatencyP50Ms: p50(this.groundedLatenciesMs),
      estimatedCostPerSuccessUsd: null,
      measurementDisclaimer:
        'Measured on current local session (mock/fake mode). Token pricing is intentionally omitted (null) rather than invented.',
    };
  }

  public getTenantSnapshot(actor: UserIdentity) {
    const t = actor.tenantId;
    return {
      actor,
      policy: this.policy,
      manifest: this.getSystemManifest(),
      projects: Array.from(this.projects.values()).filter((p) => p.tenantId === t),
      connectors: Array.from(this.connectors.values()).filter((c) => c.tenantId === t),
      decisions: Array.from(this.decisions.values()).filter((d) => d.tenantId === t),
      sources: Array.from(this.sources.values()).filter((s) => s.tenantId === t && !s.deletedAt),
      directory: this.directory.filter((d) => d.tenantId === t),
      actionPlans: Array.from(this.actionPlans.values())
        .filter((p) => p.tenantId === t)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      readbacks: Array.from(this.readbacks.values()).filter((r) => {
        const p = this.actionPlans.get(r.planId);
        return p?.tenantId === t;
      }),
      approvalRequests: Array.from(this.approvalRequests.values())
        .filter((a) => a.tenantId === t)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      savedCards: Array.from(this.savedCards.values()).filter((c) => c.tenantId === t),
      knowledgeGaps: Array.from(this.knowledgeGaps.values()).filter((g) => g.tenantId === t),
      memoryProposals: Array.from(this.memoryProposals.values()).filter((m) => m.tenantId === t),
      reconciliationJobs: Array.from(this.reconciliationJobs.values()).filter((j) => j.tenantId === t),
      feedbackEvents: Array.from(this.feedbackEvents.values())
        .filter((f) => f.tenantId === t)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      issues: this.connector
        .listIssues()
        .filter((i) =>
          Array.from(this.projects.values()).some(
            (p) => p.tenantId === t && p.repositoryId === i.repositoryId
          )
        ),
      auditLog: this.auditLog.filter((a) => a.tenantId === t).slice(0, 60),
      metrics: this.getMetrics(actor),
    };
  }
}
