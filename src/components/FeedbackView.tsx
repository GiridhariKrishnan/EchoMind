import React, { useState } from 'react';
import { Download, ShieldAlert } from 'lucide-react';
import type {
  ActionPlan,
  FeedbackEvent,
  FeedbackSeverity,
  FeedbackStage,
  FeedbackTriageStatus,
  WorkspaceMetrics,
} from '../core/types';
import { api } from '../lib/api';

interface FeedbackViewProps {
  feedbackEvents: FeedbackEvent[];
  actionPlans: ActionPlan[];
  metrics: WorkspaceMetrics;
  onRefreshWorkspace: () => Promise<void>;
  onNotify: (msg: string) => void;
}

const CATEGORIES_BY_STAGE: Record<FeedbackStage, string[]> = {
  answer: ['helpful', 'wrong_fact', 'wrong_source', 'outdated', 'missing_context', 'too_verbose'],
  recommendation: [
    'wrong_assumption',
    'missing_option',
    'incorrect_risk',
    'invalid_policy',
    'wrong_owner',
  ],
  readback: ['misheard_entity', 'incomplete_scope', 'unclear_consequences', 'too_much_friction'],
  execution: [
    'wrong_target',
    'duplicate_issue',
    'partial_failure',
    'unauthorized_attempt',
    'misleading_receipt',
  ],
  outcome: ['resolved_blocker', 'accepted_ticket', 'rejected_approval', 'reopened_issue'],
  privacy: ['do_not_retain', 'wrong_visibility', 'delete_source_or_memory'],
};

const NEXT_STATUS_OPTIONS: Partial<Record<FeedbackTriageStatus, FeedbackTriageStatus[]>> = {
  NEW: ['CLASSIFIED', 'NEEDS_REVIEW', 'DUPLICATE'],
  CLASSIFIED: ['ACCEPTED', 'REJECTED', 'DUPLICATE'],
  NEEDS_REVIEW: ['ACCEPTED', 'REJECTED'],
  ACCEPTED: ['FIX_PROPOSED'],
  FIX_PROPOSED: ['EVALUATED'],
  EVALUATED: ['RELEASED'],
  RELEASED: ['VERIFIED'],
};

export const FeedbackView: React.FC<FeedbackViewProps> = ({
  feedbackEvents,
  actionPlans,
  metrics,
  onRefreshWorkspace,
  onNotify,
}) => {
  const [stage, setStage] = useState<FeedbackStage>('execution');
  const [category, setCategory] = useState('wrong_target');
  const [severity, setSeverity] = useState<FeedbackSeverity>('medium');
  const [userComment, setUserComment] = useState('');
  const [proposedCorrection, setProposedCorrection] = useState('');
  const [consentScope, setConsentScope] = useState<FeedbackEvent['consentScope']>(
    'anonymized_eval_dataset'
  );
  const [exportedCases, setExportedCases] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const subjectPlan = actionPlans[0];
    try {
      const res = await api.submitFeedback({
        stage,
        subjectType: subjectPlan ? 'action_plan' : 'decision_record',
        subjectId: subjectPlan?.planId || 'dec_rel_42_auth',
        subjectRevision: String(subjectPlan?.revision || 1),
        category,
        severity,
        userComment,
        proposedCorrection: proposedCorrection || undefined,
        consentScope,
      });
      setUserComment('');
      setProposedCorrection('');
      await onRefreshWorkspace();
      onNotify(
        res.killSwitchTripped
          ? 'CRITICAL INCIDENT: Scoped connector writes immediately disabled and security reviewers alerted (T18).'
          : 'Reason-coded feedback recorded for reviewer triage. Raw feedback never auto-updates policy or models.'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to submit feedback.');
    }
  };

  const handleTriage = async (fb: FeedbackEvent, nextStatus: FeedbackTriageStatus) => {
    try {
      await api.triageFeedback(fb.feedbackEventId, {
        nextStatus,
        note: `Transitioned to ${nextStatus} by reviewer.`,
        evalCaseId: nextStatus === 'ACCEPTED' ? `eval_${fb.feedbackEventId.slice(-6)}` : undefined,
      });
      await onRefreshWorkspace();
      onNotify(`Feedback ${fb.feedbackEventId} -> ${nextStatus}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Triage transition failed.');
    }
  };

  const handleExportEval = async () => {
    const res = await api.exportAnonymizedFeedback();
    setExportedCases(JSON.stringify(res.cases, null, 2));
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">
          Feedback Operations, Reviewer Triage & Measured Metrics
        </h1>
        <p className="mt-0.5 text-xs text-slate-500">
          Reason-coded feedback across answer, recommendation, read-back, execution, outcome, and
          privacy stages. Critical wrong-target/unauthorized reports immediately trip the scoped
          connector write kill-switch.
        </p>
      </div>

      {/* Measured Metrics Strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Completed / Authorized Attempts</p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {metrics.completedWorkflows} / {metrics.totalAuthorizedAttempts}
          </p>
          <p className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
            Partial {metrics.partialWorkflows} · Unknown {metrics.unknownWorkflows} · Blocked{' '}
            {metrics.blockedUnauthorizedAttempts}
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">First Ack vs. Grounded Latency (p50)</p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {metrics.ackLatencyP50Ms}ms / {metrics.groundedAnswerLatencyP50Ms}ms
          </p>
          <p className="mt-1 text-[11px] text-slate-500">Reported separately per PRD §15</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Feedback Closure</p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {metrics.feedbackClosed} / {metrics.feedbackTotal}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">Zero auto-training from raw feedback</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-500">Cost per Successful Workflow</p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {metrics.estimatedCostPerSuccessUsd === null
              ? 'Not measured (mock)'
              : `$${metrics.estimatedCostPerSuccessUsd.toFixed(4)}`}
          </p>
          <p className="mt-1 text-[11px] text-slate-500">No invented token prices</p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Submit Feedback Form */}
        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900">Submit Reason-Coded Feedback</h2>
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-3 space-y-3">
            <div>
              <label htmlFor="fb-stage" className="block text-xs font-medium text-slate-700">
                Workflow Stage
              </label>
              <select
                id="fb-stage"
                value={stage}
                onChange={(e) => {
                  const next = e.target.value as FeedbackStage;
                  setStage(next);
                  setCategory(CATEGORIES_BY_STAGE[next][0]);
                }}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs"
              >
                <option value="answer">After Answer</option>
                <option value="recommendation">After Recommendation</option>
                <option value="readback">After Read-Back</option>
                <option value="execution">After Execution</option>
                <option value="outcome">After Downstream Outcome</option>
                <option value="privacy">Privacy / Retention</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="fb-cat" className="block text-xs font-medium text-slate-700">
                  Reason Code
                </label>
                <select
                  id="fb-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  {CATEGORIES_BY_STAGE[stage].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="fb-sev" className="block text-xs font-medium text-slate-700">
                  Severity
                </label>
                <select
                  id="fb-sev"
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as FeedbackSeverity)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                  <option value="critical">critical (kill-switch on wrong_target)</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="fb-comment" className="block text-xs font-medium text-slate-700">
                Observation (No rating required for security incidents)
              </label>
              <textarea
                id="fb-comment"
                required
                rows={3}
                value={userComment}
                onChange={(e) => setUserComment(e.target.value)}
                placeholder="Describe factual error, wrong target, or read-back discrepancy..."
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>

            <div>
              <label htmlFor="fb-corr" className="block text-xs font-medium text-slate-700">
                Proposed Correction (Optional)
              </label>
              <input
                id="fb-corr"
                value={proposedCorrection}
                onChange={(e) => setProposedCorrection(e.target.value)}
                placeholder="Expected citation, target, or policy rule..."
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>

            <div>
              <label htmlFor="fb-consent" className="block text-xs font-medium text-slate-700">
                Consent Scope
              </label>
              <select
                id="fb-consent"
                value={consentScope}
                onChange={(e) =>
                  setConsentScope(e.target.value as FeedbackEvent['consentScope'])
                }
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="anonymized_eval_dataset">Anonymized Eval Dataset (Opt-In)</option>
                <option value="internal_review_only">Internal Review Only</option>
                <option value="privacy_deletion_request">Privacy / Deletion Request</option>
              </select>
            </div>

            <button
              type="submit"
              className="w-full rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Submit Feedback Event
            </button>
          </form>
        </section>

        {/* Reviewer Triage Inbox */}
        <section className="lg:col-span-2 rounded-lg border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Reviewer Triage Inbox ({feedbackEvents.length})
            </h2>
            <button
              type="button"
              onClick={() => void handleExportEval()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export Anonymized Eval Cases
            </button>
          </div>

          {feedbackEvents.length === 0 ? (
            <p className="text-xs text-slate-500">
              No feedback events submitted yet. Submit a critical &ldquo;wrong_target&rdquo; report
              to observe the automatic scoped connector write kill-switch.
            </p>
          ) : (
            <div className="space-y-3">
              {feedbackEvents.map((fb) => {
                const nextOptions = NEXT_STATUS_OPTIONS[fb.triageStatus] ?? [];
                return (
                  <div
                    key={fb.feedbackEventId}
                    className={`rounded-md border p-3.5 text-xs space-y-2 ${
                      fb.triggeredKillSwitch
                        ? 'border-red-300 bg-red-50/50'
                        : 'border-slate-200 bg-slate-50/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-slate-900">
                        {fb.feedbackEventId} · {fb.stage} / {fb.category} · {fb.severity}
                      </span>
                      <span className="font-mono text-[11px] text-indigo-700 font-semibold">
                        {fb.triageStatus} · Role: {fb.assignedReviewerRole}
                      </span>
                    </div>
                    {fb.triggeredKillSwitch && (
                      <p className="flex items-center gap-1.5 text-[11px] font-semibold text-red-700">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        Tripped scoped connector write kill-switch pending security review.
                      </p>
                    )}
                    <p className="text-slate-700">{fb.userComment}</p>
                    {fb.proposedCorrection && (
                      <p className="text-slate-600">Proposed fix: {fb.proposedCorrection}</p>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="font-mono text-[11px] text-slate-500">
                        Subject {fb.subjectId} rev {fb.subjectRevision} · Consent: {fb.consentScope}
                        {fb.evalCaseId ? ` · Eval ${fb.evalCaseId}` : ''}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {nextOptions.map((next) => (
                          <button
                            key={next}
                            type="button"
                            onClick={() => void handleTriage(fb, next)}
                            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-100"
                          >
                            Move to {next}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {exportedCases && (
            <div className="space-y-1 border-t border-slate-200 pt-3">
              <p className="text-xs font-semibold text-slate-800">
                Consent-Gated Anonymized Eval Export (PII Stripped)
              </p>
              <pre className="max-h-48 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-800">
                {exportedCases}
              </pre>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
