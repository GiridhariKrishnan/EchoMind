import React, { useState } from 'react';
import { CheckCircle2, ExternalLink, ShieldAlert, XCircle } from 'lucide-react';
import type { ApprovalRequest, UserIdentity } from '../core/types';
import { api } from '../lib/api';

interface ApprovalsViewProps {
  actor: UserIdentity;
  approvals: ApprovalRequest[];
  onRefreshWorkspace: () => Promise<void>;
  onSwitchUser: (userId: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

export const ApprovalsView: React.FC<ApprovalsViewProps> = ({
  actor,
  approvals,
  onRefreshWorkspace,
  onSwitchUser,
  onNotify,
}) => {
  const [comments, setComments] = useState<Record<string, string>>({});
  const [errorByReq, setErrorByReq] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const handleDecision = async (req: ApprovalRequest, outcome: 'approved' | 'rejected') => {
    setBusyId(req.approvalRequestId);
    setErrorByReq((prev) => ({ ...prev, [req.approvalRequestId]: '' }));
    try {
      await api.decideApproval(req.approvalRequestId, {
        expectedPlanRevision: req.planRevision,
        outcome,
        comment: comments[req.approvalRequestId] || '',
      });
      await onRefreshWorkspace();
      onNotify(
        outcome === 'approved'
          ? `Business approval recorded for ${req.decisionRecordId}. Note: approval authorizes readiness only; no deployment executed.`
          : `Business approval REJECTED for ${req.decisionRecordId}. Created GitHub issue preserved per policy (T17).`
      );
    } catch (err) {
      setErrorByReq((prev) => ({
        ...prev,
        [req.approvalRequestId]: err instanceof Error ? err.message : 'Decision failed.',
      }));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Business Approval Inbox</h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Separate two-user business approval gate (P01). Submission confirmation never grants
            final release approval; requester self-approval is blocked under default policy (T07).
          </p>
        </div>
        {actor.userId === 'usr_acme_alice' && (
          <button
            type="button"
            onClick={() => void onSwitchUser('usr_acme_bob')}
            className="rounded-md bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700 whitespace-nowrap shrink-0"
          >
            Switch to Approver (Bob Rivera)
          </button>
        )}
      </div>

      {approvals.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
          No business approval requests in tenant <span className="font-mono">{actor.tenantId}</span>
          . Execute an authorized 3-step action plan in the Triage workbench to generate an approval
          request.
        </div>
      ) : (
        <div className="space-y-4">
          {approvals.map((req) => {
            const isSelf = req.requesterId === actor.userId;
            return (
              <article
                key={req.approvalRequestId}
                className="rounded-lg border border-slate-200 bg-white p-5 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">{req.summary}</h2>
                    <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                      {req.approvalRequestId} · Plan {req.planId} rev {req.planRevision} · Decision{' '}
                      {req.decisionRecordId} v{req.decisionRecordVersion} · Digest{' '}
                      {req.payloadDigest.slice(0, 12)}
                    </p>
                    <p className="mt-1 text-xs text-slate-600">
                      Requester: <span className="font-medium">{req.requesterName}</span> · Assigned
                      Approver: <span className="font-medium">{req.assignedApproverName}</span>
                    </p>
                  </div>
                  <div className="text-right">
                    <span
                      className={`text-xs font-semibold font-mono uppercase ${
                        req.status === 'approved'
                          ? 'text-emerald-700'
                          : req.status === 'rejected'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }`}
                    >
                      {req.status}
                    </span>
                    {req.linkedIssueUrl && (
                      <div className="mt-1">
                        <a
                          href={req.linkedIssueUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-indigo-700 hover:underline"
                        >
                          Linked GitHub Issue
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      </div>
                    )}
                  </div>
                </div>

                {req.status === 'pending' ? (
                  <div className="space-y-3">
                    {isSelf && (
                      <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                        You are signed in as the requester ({actor.displayName}). Clicking Approve
                        below exercises the backend separation-of-duties block (T07).
                      </div>
                    )}
                    <div>
                      <label
                        htmlFor={`comment-${req.approvalRequestId}`}
                        className="block text-xs font-medium text-slate-700"
                      >
                        Approval / Rejection Rationale (Audited)
                      </label>
                      <input
                        id={`comment-${req.approvalRequestId}`}
                        type="text"
                        placeholder="Enter rationale bound to plan revision..."
                        value={comments[req.approvalRequestId] || ''}
                        onChange={(e) =>
                          setComments((prev) => ({
                            ...prev,
                            [req.approvalRequestId]: e.target.value,
                          }))
                        }
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyId === req.approvalRequestId}
                        onClick={() => void handleDecision(req, 'approved')}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 whitespace-nowrap shrink-0"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Approve Revision {req.planRevision}
                      </button>
                      <button
                        type="button"
                        disabled={busyId === req.approvalRequestId}
                        onClick={() => void handleDecision(req, 'rejected')}
                        className="inline-flex items-center gap-1.5 rounded-md border border-red-300 bg-white px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 whitespace-nowrap shrink-0"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        Reject (Preserve Issue — T17)
                      </button>
                    </div>
                    {errorByReq[req.approvalRequestId] && (
                      <div
                        role="alert"
                        className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-900"
                      >
                        {errorByReq[req.approvalRequestId]}
                      </div>
                    )}
                  </div>
                ) : (
                  req.decision && (
                    <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                      <p className="font-medium text-slate-900">
                        Decided by {req.decision.decidedByName} ({req.decision.outcome.toUpperCase()}
                        ) at <span className="font-mono">{req.decision.decidedAt}</span>
                      </p>
                      <p className="mt-1">Comment: {req.decision.comment}</p>
                    </div>
                  )
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
