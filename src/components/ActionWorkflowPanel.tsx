import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import type {
  ActionPlan,
  DecisionRecord,
  EvidenceSet,
  Project,
  ReadbackSession,
  ReconciliationJob,
} from '../core/types';
import { api, ApiClientError } from '../lib/api';

interface ActionWorkflowPanelProps {
  project: Project;
  decision: DecisionRecord | null;
  evidenceSet: EvidenceSet | null;
  conversationId: string;
  activePlan: ActionPlan | null;
  activeReadback: ReadbackSession | null;
  reconciliationJobs: ReconciliationJob[];
  onPlanUpdated: (plan: ActionPlan) => void;
  onRefreshWorkspace: () => Promise<void>;
  onSpeakReadback: (readbackId: string, canonicalText: string) => boolean;
  onSendBargeIn: () => void;
  onNotify: (msg: string) => void;
}

const PLAN_STATE_COLOR: Record<string, string> = {
  PROPOSED: 'text-slate-800',
  READBACK_PENDING: 'text-amber-700',
  AWAITING_CONFIRMATION: 'text-indigo-700',
  AUTHORIZED: 'text-indigo-800',
  EXECUTING: 'text-indigo-700',
  SUCCEEDED: 'text-emerald-700',
  PARTIAL: 'text-amber-700',
  UNKNOWN: 'text-amber-800',
  FAILED: 'text-red-700',
  STALE: 'text-red-700',
  CANCELED: 'text-slate-500',
  EXPIRED: 'text-red-700',
};

export const ActionWorkflowPanel: React.FC<ActionWorkflowPanelProps> = ({
  project,
  decision,
  evidenceSet,
  conversationId,
  activePlan,
  activeReadback,
  reconciliationJobs,
  onPlanUpdated,
  onRefreshWorkspace,
  onSpeakReadback,
  onSendBargeIn,
  onNotify,
}) => {
  const [issueTitle, setIssueTitle] = useState(
    'Fix PKCE refresh-token race condition causing 3.4% 401 drops in v4.2'
  );
  const [issueBody, setIssueBody] = useState(
    'Evidence: INC-2026-1148 & Release Policy v4.2. Non-atomic refresh-token rotation in auth-gateway/src/token_refresh.py causes 3.4% HTTP 401 drops. Remediation: add single-flight Redis lease with 5s grace window.'
  );
  const [assigneeQuery, setAssigneeQuery] = useState('priya-nair');
  const [approverQuery, setApproverQuery] = useState('Bob Rivera');
  const [labelsInput, setLabelsInput] = useState('blocker, security, release-4.2');
  const [resolutionError, setResolutionError] = useState<string | null>(null);
  const [ambiguousChoices, setAmbiguousChoices] = useState<
    Array<{ displayName: string; githubLogin: string; team: string }>
  >([]);
  const [busy, setBusy] = useState(false);

  // Inline revision state (T03)
  const [editingRevision, setEditingRevision] = useState(false);
  const [reviseTitle, setReviseTitle] = useState('');

  // Optional local record failure simulation toggle for T09
  const [simLocalFail, setSimLocalFail] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const labelsArray = labelsInput
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const handlePropose = async () => {
    if (!evidenceSet) {
      setResolutionError('Run a triage retrieval query first to bind verified evidence.');
      return;
    }
    setBusy(true);
    setResolutionError(null);
    setAmbiguousChoices([]);
    setActionError(null);
    try {
      const { plan } = await api.proposeActionPlan({
        projectId: project.projectId,
        conversationId,
        evidenceSetId: evidenceSet.evidenceSetId,
        issueTitle,
        issueBody,
        assigneeQuery,
        approverQuery,
        labels: labelsArray,
      });
      onPlanUpdated(plan);
      await onRefreshWorkspace();
      onNotify(`Proposed immutable plan ${plan.planId} (rev ${plan.revision}).`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setResolutionError(err.message);
        const amb = err.details?.ambiguousAssignees as
          | Array<{ displayName: string; githubLogin: string; team: string }>
          | undefined;
        if (amb && amb.length > 0) setAmbiguousChoices(amb);
      } else {
        setResolutionError(err instanceof Error ? err.message : 'Proposal failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRevise = async () => {
    if (!activePlan || !reviseTitle.trim()) return;
    setBusy(true);
    setActionError(null);
    try {
      const { plan } = await api.reviseActionPlan(activePlan.planId, {
        expectedRevision: activePlan.revision,
        issueTitle: reviseTitle.trim(),
      });
      onPlanUpdated(plan);
      setEditingRevision(false);
      await onRefreshWorkspace();
      onNotify(
        `Revised to rev ${plan.revision} (new digest ${plan.payloadDigest.slice(0, 12)}). Prior confirmation invalidated.`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Revision failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunReadback = async (
    mode: 'voice' | 'accessible_text_review',
    simulateInterrupt = false
  ) => {
    if (!activePlan) return;
    setBusy(true);
    setActionError(null);
    try {
      const { readback } = await api.startReadback(activePlan.planId, {
        expectedRevision: activePlan.revision,
        mode,
      });

      if (mode === 'voice' && !simulateInterrupt) {
        onSpeakReadback(readback.readbackId, readback.canonicalText);
      }
      if (simulateInterrupt) {
        onSendBargeIn();
      }

      const completed = await api.completeReadback(activePlan.planId, {
        readbackId: readback.readbackId,
        outputTranscript: simulateInterrupt
          ? readback.canonicalText.slice(0, 95)
          : readback.canonicalText,
        playbackCompleted: !simulateInterrupt,
        interrupted: simulateInterrupt,
        mode,
      });

      onPlanUpdated(completed.plan);
      await onRefreshWorkspace();
      onNotify(
        simulateInterrupt
          ? 'Read-back interrupted by barge-in: playback flushed and confirmation blocked (T04).'
          : mode === 'accessible_text_review'
            ? 'Audited accessible text review recorded. Ready for authenticated confirmation.'
            : 'Canonical spoken read-back coverage verified (100% critical tokens). Ready for authenticated confirmation.'
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Read-back failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm = async (
    channel: 'authenticated_screen' | 'accessible_text_review' | 'voice_only'
  ) => {
    if (!activePlan) return;
    setBusy(true);
    setActionError(null);
    try {
      const { plan } = await api.confirmActionPlan(activePlan.planId, {
        expectedRevision: activePlan.revision,
        payloadDigest: activePlan.payloadDigest,
        channel,
      });
      onPlanUpdated(plan);
      await onRefreshWorkspace();
      onNotify(`Confirmation grant issued for rev ${plan.revision}. Ready to execute.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Confirmation rejected.');
    } finally {
      setBusy(false);
    }
  };

  const handleExecute = async () => {
    if (!activePlan) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await api.executeActionPlan(activePlan.planId, {
        simulateLocalRecordFailure: simLocalFail,
      });
      onPlanUpdated(res.plan);
      await onRefreshWorkspace();
      onNotify(
        res.plan.state === 'SUCCEEDED'
          ? 'All 3 steps executed. Receipts persisted; business approval is now PENDING separate approver review.'
          : `Execution finished in state ${res.plan.state}. Inspect operation receipts for safe recovery.`
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Execution blocked.');
      await onRefreshWorkspace();
    } finally {
      setBusy(false);
    }
  };

  const handleReconcile = async () => {
    if (!activePlan) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await api.reconcileUnknownPlan(activePlan.planId);
      onPlanUpdated(res.plan);
      await onRefreshWorkspace();
      onNotify(res.reconciliationJob.note);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Reconciliation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRetryPartial = async () => {
    if (!activePlan) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await api.retryPartialPlan(activePlan.planId);
      onPlanUpdated(res.plan);
      await onRefreshWorkspace();
      onNotify('Retried only eligible remaining steps while preserving GitHub issue receipt.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Partial retry failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!activePlan) return;
    setBusy(true);
    setActionError(null);
    try {
      const res = await api.cancelActionPlan(activePlan.planId);
      onPlanUpdated(res.plan);
      await onRefreshWorkspace();
      onNotify(res.note);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Cancel failed.');
    } finally {
      setBusy(false);
    }
  };

  const activeRecJob = activePlan
    ? reconciliationJobs.find((j) => j.planId === activePlan.planId)
    : undefined;

  return (
    <div className="space-y-6">
      {/* 1. Decision Options Card (D01) */}
      {decision && (
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Release Decision Register · {decision.releaseName}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                {decision.decisionId} · v{decision.version} · TZ {decision.timezone} · Register:{' '}
                {decision.status} · Business Approval: {decision.businessApprovalStatus}
              </p>
            </div>
            {decision.linkedIssueUrl && (
              <a
                href={decision.linkedIssueUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"
              >
                Issue #{decision.linkedIssueNumber}
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </div>

          <p className="mt-3 text-xs text-slate-700 leading-relaxed">{decision.rationale}</p>

          <div className="mt-4 grid gap-3 md:grid-cols-3">
            {decision.options.map((opt) => {
              const isRec = opt.optionId === decision.recommendedOptionId;
              return (
                <div
                  key={opt.optionId}
                  className={`rounded-md border p-3.5 text-xs ${
                    isRec ? 'border-indigo-300 bg-indigo-50/40' : 'border-slate-200 bg-slate-50/40'
                  }`}
                >
                  <p className="font-semibold text-slate-900">{opt.label}</p>
                  <p className="mt-1 text-slate-600 leading-relaxed">{opt.summary}</p>
                  <p className="mt-2 text-[11px] text-slate-500">
                    Policy: {opt.policyCompliant ? 'Compliant' : 'Requires Exception'} · Approver:{' '}
                    {opt.requiredApprovals.join(', ')}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-600">Risk: {opt.risks[0]}</p>
                  <p className="mt-1 text-[11px] text-slate-500">Unknown: {opt.unknowns[0]}</p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 2. Target Resolution & Action Plan Builder (A01, A02) */}
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Canonical Target Resolution & Action Plan Builder
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Resolves exact repository, assignee, labels, approver, and duplicate issues before
              preview.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-600">
            Repo: {project.repositoryFullName} ({project.repositoryId})
          </span>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <label htmlFor="plan-issue-title" className="block text-xs font-medium text-slate-700">
              GitHub Issue Title
            </label>
            <input
              id="plan-issue-title"
              type="text"
              value={issueTitle}
              onChange={(e) => setIssueTitle(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="plan-issue-body" className="block text-xs font-medium text-slate-700">
              GitHub Issue Body (Full Payload Preview)
            </label>
            <textarea
              id="plan-issue-body"
              rows={2}
              value={issueBody}
              onChange={(e) => setIssueBody(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="plan-assignee" className="block text-xs font-medium text-slate-700">
              Assignee (Try &ldquo;Alex&rdquo; to test T02 ambiguity block)
            </label>
            <input
              id="plan-assignee"
              type="text"
              value={assigneeQuery}
              onChange={(e) => setAssigneeQuery(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="plan-approver" className="block text-xs font-medium text-slate-700">
              Business Approver (Distinct under default policy)
            </label>
            <input
              id="plan-approver"
              type="text"
              value={approverQuery}
              onChange={(e) => setApproverQuery(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="md:col-span-2 flex flex-wrap items-end justify-between gap-3">
            <div className="flex-1 min-w-[220px]">
              <label htmlFor="plan-labels" className="block text-xs font-medium text-slate-700">
                Labels (Validated against installation allowlist)
              </label>
              <input
                id="plan-labels"
                type="text"
                value={labelsInput}
                onChange={(e) => setLabelsInput(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePropose()}
              className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              Resolve & Propose 3-Step Plan
            </button>
          </div>
        </div>

        {resolutionError && (
          <div
            role="alert"
            className="mt-4 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-900"
          >
            <p className="font-semibold">Target Resolution Blocked</p>
            <p className="mt-0.5">{resolutionError}</p>
            {ambiguousChoices.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {ambiguousChoices.map((c) => (
                  <button
                    key={c.githubLogin}
                    type="button"
                    onClick={() => {
                      setAssigneeQuery(c.githubLogin);
                      setResolutionError(null);
                      setAmbiguousChoices([]);
                    }}
                    className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-900 hover:bg-red-100"
                  >
                    Select {c.displayName} (@{c.githubLogin} · {c.team})
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 3. Active Action Plan Diff, Canonical Read-Back, Confirmation & Timeline */}
      {activePlan && (
        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  Action Plan {activePlan.planId} · Rev {activePlan.revision}
                </h2>
                <span
                  className={`text-xs font-semibold font-mono ${
                    PLAN_STATE_COLOR[activePlan.state] || 'text-slate-800'
                  }`}
                >
                  {activePlan.state}
                </span>
              </div>
              <p className="mt-1 text-[11px] font-mono text-slate-500 tabular-nums break-all">
                SHA-256 Digest: {activePlan.payloadDigest} · Policy {activePlan.policyVersion} ·
                Evidence {activePlan.evidenceVersion}
              </p>
              {activePlan.invalidatedReason && (
                <p className="mt-1 text-xs font-medium text-red-700">
                  Invalidated: {activePlan.invalidatedReason}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!['EXECUTING', 'SUCCEEDED', 'PARTIAL', 'UNKNOWN', 'CANCELED'].includes(
                activePlan.state
              ) && (
                <button
                  type="button"
                  onClick={() => {
                    setReviseTitle(String(activePlan.operations[0]?.args.title ?? ''));
                    setEditingRevision((v) => !v);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                  Revise Plan
                </button>
              )}
              {!['SUCCEEDED', 'CANCELED'].includes(activePlan.state) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCancel()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  Cancel
                </button>
              )}
            </div>
          </div>

          {editingRevision && (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 space-y-2">
              <label htmlFor="revise-title-input" className="block text-xs font-medium text-slate-800">
                Edit Issue Title (Creates Rev {activePlan.revision + 1} & Invalidates Old Grants — T03)
              </label>
              <div className="flex gap-2">
                <input
                  id="revise-title-input"
                  type="text"
                  value={reviseTitle}
                  onChange={(e) => setReviseTitle(e.target.value)}
                  className="flex-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRevise()}
                  className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
                >
                  Save Revision
                </button>
              </div>
            </div>
          )}

          {/* Action Diff Table (Material Before/After + Dependencies + Receipts) */}
          <div className="overflow-x-auto">
            <table className="w-full table-fixed text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="w-[30%] py-2 pr-3">Step / Operation</th>
                  <th className="w-[10%] py-2 pr-3">Deps</th>
                  <th className="w-[28%] py-2 pr-3">Material Before -&gt; After</th>
                  <th className="w-[11%] py-2 pr-3">State</th>
                  <th className="w-[21%] py-2">Verified Receipt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activePlan.operations.map((op, idx) => {
                  const fmtEntries = (obj: Record<string, unknown>) =>
                    Object.entries(obj)
                      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
                      .join(' · ');
                  return (
                    <tr key={op.operationId} className="align-top">
                      <td className="py-2.5 pr-3 break-words">
                        <p className="font-medium text-slate-900">
                          {idx + 1}. {op.title}
                        </p>
                        <p className="mt-0.5 text-[11px] font-mono text-slate-500 break-all">
                          {op.idempotencyKey} · {op.externalExposure ? 'External' : 'Local DB'}
                        </p>
                        {op.kind === 'github_create_issue' && (
                          <p className="mt-1 text-[11px] text-slate-600">
                            &ldquo;{String(op.args.title)}&rdquo; · @{String(op.args.assigneeLogin)}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-500">
                        {op.dependsOn.length === 0 ? 'None' : `Step ${idx}`}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-600 break-words space-y-1">
                        <div>
                          <span className="text-slate-400">Before:</span>{' '}
                          {fmtEntries(op.beforeValues)}
                        </div>
                        <div className="text-slate-900">
                          <span className="text-slate-500">After:</span>{' '}
                          {fmtEntries(op.afterValues)}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono font-semibold text-[11px] text-slate-800">
                        {op.state}
                      </td>
                      <td className="py-2.5 text-[11px] font-mono text-slate-700 break-words">
                        {!op.receipt ? (
                          <span className="text-slate-400">Pending dispatch</span>
                        ) : (
                          <div className="space-y-0.5">
                            <div>
                              {op.receipt.status} · {op.receipt.provider}
                              {op.receipt.isMockProvider ? ' (MOCK)' : ''}
                            </div>
                            {op.receipt.externalUrl && (
                              <div className="text-indigo-700 break-all">
                                #{op.receipt.externalId} · {op.receipt.externalUrl}
                              </div>
                            )}
                            {op.receipt.localVersion && (
                              <div>Decision v{op.receipt.localVersion}</div>
                            )}
                            {op.receipt.externalId && !op.receipt.externalUrl && (
                              <div>ID: {op.receipt.externalId}</div>
                            )}
                            {op.receipt.reconciledAt && (
                              <div className="text-emerald-700">Reconciled via marker</div>
                            )}
                            {op.receipt.errorMessage && (
                              <div className="text-red-700">{op.receipt.errorMessage}</div>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Read-Back & Authenticated Confirmation Panel (A03, A04, T04, T05) */}
          {['PROPOSED', 'READBACK_PENDING', 'AWAITING_CONFIRMATION', 'AUTHORIZED'].includes(
            activePlan.state
          ) && (
            <div className="rounded-md border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-slate-900">
                    Deterministic Server Read-Back & Authenticated Confirmation Gate
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Shared-space notice: spoken read-back may be audible nearby. Voice confirmation
                    alone cannot authorize external writes.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRunReadback('voice', false)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 whitespace-nowrap shrink-0"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Play Canonical Read-Back
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRunReadback('voice', true)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap shrink-0"
                  >
                    <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                    Simulate Barge-In (T04)
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRunReadback('accessible_text_review', false)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 whitespace-nowrap shrink-0"
                  >
                    Audited Text Review (T16)
                  </button>
                </div>
              </div>

              {activeReadback && (
                <div className="rounded-md border border-slate-200 bg-white p-3 text-xs space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                    <span className="text-slate-500">
                      Read-back {activeReadback.readbackId} · Mode: {activeReadback.mode}
                    </span>
                    <span
                      className={
                        activeReadback.eligibleForConfirmation
                          ? 'font-semibold text-emerald-700'
                          : 'font-semibold text-red-700'
                      }
                    >
                      Coverage: {Math.round(activeReadback.coverageRatio * 100)}% ·{' '}
                      {activeReadback.interrupted
                        ? 'INTERRUPTED (Blocked)'
                        : activeReadback.eligibleForConfirmation
                          ? 'Eligible for On-Screen Confirm'
                          : 'Incomplete (Replay Required)'}
                    </span>
                  </div>
                  <p className="text-slate-700 leading-relaxed">{activeReadback.canonicalText}</p>
                  {activeReadback.ineligibilityReason && (
                    <p className="text-xs font-medium text-red-700">
                      {activeReadback.ineligibilityReason}
                    </p>
                  )}
                </div>
              )}

              {/* Confirmation Actions */}
              {activePlan.state === 'AWAITING_CONFIRMATION' && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <span className="text-xs text-slate-600">
                    Binds actor, tenant, rev {activePlan.revision}, and SHA-256 digest{' '}
                    <span className="font-mono">{activePlan.payloadDigest.slice(0, 12)}</span>.
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleConfirm('voice_only')}
                      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                    >
                      Test Voice-Only &ldquo;Yes&rdquo; (Blocked T05)
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void handleConfirm(
                          activeReadback?.mode === 'accessible_text_review'
                            ? 'accessible_text_review'
                            : 'authenticated_screen'
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
                    >
                      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                      Confirm & Authorize Rev {activePlan.revision}
                    </button>
                  </div>
                </div>
              )}

              {/* Dispatch Execution */}
              {activePlan.state === 'AUTHORIZED' && (
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={simLocalFail}
                      onChange={(e) => setSimLocalFail(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600"
                    />
                    Simulate local DB failure after GitHub issue creation (Test T09 PARTIAL)
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleExecute()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap shrink-0"
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    Execute Authorized Plan (3 Steps)
                  </button>
                </div>
              )}
            </div>
          )}

          {/* UNKNOWN Reconciliation Panel (T08) */}
          {activePlan.state === 'UNKNOWN' && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-amber-950">
                <p className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  External Outcome UNKNOWN — Blind Retry Blocked (T08)
                </p>
                <p className="mt-1">
                  {activeRecJob?.note ||
                    'GitHub timed out after dispatch. Reconcile using durable correlation marker before any retry.'}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReconcile()}
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-800 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-900 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Run Marker Reconciliation
              </button>
            </div>
          )}

          {/* PARTIAL Recovery Panel (T09) */}
          {activePlan.state === 'PARTIAL' && (
            <div className="rounded-md border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-amber-950">
                <p className="font-semibold">
                  PARTIAL Execution — Created GitHub Issue Preserved (T09)
                </p>
                <p className="mt-1">
                  Step 1 receipt is preserved and will NOT be auto-deleted or duplicated. Retry only
                  eligible remaining local steps.
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRetryPartial()}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry Remaining Steps Only
              </button>
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-900"
            >
              {actionError}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
