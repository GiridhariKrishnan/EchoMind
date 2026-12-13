import React, { useState } from 'react';
import { Play, Power, ShieldCheck } from 'lucide-react';
import type { ActionPlan, AuditEvent, ConnectorInstallation, UserIdentity } from '../core/types';
import { api, WorkspaceSnapshot } from '../lib/api';

interface AdminViewProps {
  actor: UserIdentity;
  connectors: ConnectorInstallation[];
  manifest: WorkspaceSnapshot['manifest'];
  actionPlans: ActionPlan[];
  auditLog: AuditEvent[];
  onRefreshWorkspace: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export const AdminView: React.FC<AdminViewProps> = ({
  actor,
  connectors,
  manifest,
  actionPlans,
  auditLog,
  onRefreshWorkspace,
  onNotify,
}) => {
  const [timeoutFault, setTimeoutFault] = useState(false);
  const [delayChecks, setDelayChecks] = useState(1);
  const [mcpOutput, setMcpOutput] = useState<string | null>(null);
  const [mcpTool, setMcpTool] = useState('request_action_confirmation');

  const handleToggleConnector = async (conn: ConnectorInstallation) => {
    try {
      await api.toggleConnector(
        conn.installationId,
        !conn.writesEnabled,
        conn.writesEnabled ? 'Manually paused by security admin' : 'Cleared after security review'
      );
      await onRefreshWorkspace();
      onNotify(
        `Connector ${conn.repositoryFullName} writes ${conn.writesEnabled ? 'DISABLED' : 'ENABLED'}.`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Admin role required to toggle connector.');
    }
  };

  const handleApplyFaults = async (nextTimeout: boolean, nextDelay: number) => {
    try {
      const res = await api.setFaults({
        timeoutAfterCreate: nextTimeout,
        reconciliationDelayChecks: nextDelay,
      });
      setTimeoutFault(res.faults.timeoutAfterCreate);
      setDelayChecks(res.faults.reconciliationDelayChecks);
      onNotify(
        res.faults.timeoutAfterCreate
          ? `Armed one-shot GitHub timeout-after-create fault (T08, ${res.faults.reconciliationDelayChecks} lag check).`
          : 'Cleared mock connector fault injection.'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to configure faults.');
    }
  };

  const handleTestMcp = async () => {
    try {
      if (mcpTool === 'tools/list') {
        const res = await api.callMcp('tools/list');
        setMcpOutput(JSON.stringify(res, null, 2));
        return;
      }
      const latestPlan = actionPlans[0];
      const args =
        mcpTool === 'request_action_confirmation'
          ? {
              planId: latestPlan?.planId || 'pln_missing',
              expectedRevision: latestPlan?.revision || 1,
              approved: true, // Intentionally tests T13 confirmation bypass block
            }
          : mcpTool === 'search_knowledge'
            ? { query: 'PKCE refresh token release policy v4.2' }
            : { planId: latestPlan?.planId || 'pln_missing' };

      const res = await api.callMcp('tools/call', { name: mcpTool, arguments: args });
      setMcpOutput(JSON.stringify(res, null, 2));
    } catch (err) {
      setMcpOutput(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }, null, 2));
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">
          Admin Governance, Connector Kill-Switch & MCP Parity Inspector
        </h1>
        <p className="mt-0.5 text-xs text-slate-500">
          Scoped GitHub App installation controls, mock failure-injection harness (T08), live MCP
          JSON-RPC gateway verifier (T13), and append-only audit trail.
        </p>
      </div>

      {/* Connector Installations & Fault Injection */}
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">Connector Installations</h2>
          {connectors.map((conn) => (
            <div key={conn.installationId} className="rounded-md border border-slate-200 p-4 text-xs">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-slate-900">{conn.repositoryFullName}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                    {conn.installationId} · Mode: {conn.mode.toUpperCase()} · Labels:{' '}
                    {conn.allowedLabels.join(', ')}
                  </p>
                  <p
                    className={`mt-1.5 font-semibold ${
                      conn.writesEnabled ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    Writes: {conn.writesEnabled ? 'ENABLED' : 'DISABLED (Kill-Switch Active)'}
                  </p>
                  {conn.killSwitchReason && (
                    <p className="mt-1 text-red-700">{conn.killSwitchReason}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleToggleConnector(conn)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Power className="h-3.5 w-3.5" aria-hidden="true" />
                  {conn.writesEnabled ? 'Disable Writes' : 'Re-Enable Writes'}
                </button>
              </div>
              {!actor.roles.includes('admin') && !actor.roles.includes('security_admin') && (
                <p className="mt-2 text-[11px] text-slate-500">
                  Switch to Dana Park (Admin / Security Admin) to toggle connector write gates.
                </p>
              )}
            </div>
          ))}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Mock Connector Fault Injection (T08 Test Harness)
          </h2>
          <p className="text-xs text-slate-600">
            Arm a one-shot GitHub HTTP timeout occurring after remote issue creation to test
            UNKNOWN reconciliation and search indexing lag without duplicate writes.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-slate-800">
              <input
                type="checkbox"
                checked={timeoutFault}
                onChange={(e) => void handleApplyFaults(e.target.checked, delayChecks)}
                className="rounded border-slate-300 text-indigo-600"
              />
              Inject Timeout-After-Create (next execute)
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-slate-800">
              Reconciliation lag checks:
              <select
                value={delayChecks}
                onChange={(e) => void handleApplyFaults(timeoutFault, Number(e.target.value))}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono"
              >
                <option value={0}>0</option>
                <option value={1}>1</option>
                <option value={2}>2</option>
              </select>
            </label>
          </div>

          <div className="border-t border-slate-200 pt-3 text-[11px] font-mono text-slate-600 space-y-1">
            <p>
              Policy: {manifest.policyVersion} · Prompt v{manifest.promptTemplateVersion} (
              {manifest.promptSha256.slice(0, 12)})
            </p>
            <p>
              Embeddings: {manifest.embeddingManifest.provider} (
              {manifest.embeddingManifest.modelRevision}, {manifest.embeddingManifest.dimensions}d)
            </p>
            <p>{manifest.embeddingManifest.ftsNote}</p>
          </div>
        </section>
      </div>

      {/* MCP JSON-RPC Parity Inspector (T13) */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              MCP Gateway Inspector (/mcp · Shared Backend Policy Only)
            </h2>
            <p className="text-xs text-slate-500">
              Verify T13: calling request_action_confirmation with approved=true returns a pending
              approval URL and performs zero writes.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="Select MCP tool"
              value={mcpTool}
              onChange={(e) => setMcpTool(e.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono"
            >
              <option value="request_action_confirmation">request_action_confirmation (T13)</option>
              <option value="tools/list">tools/list (10 tools)</option>
              <option value="search_knowledge">search_knowledge</option>
              <option value="get_action_status">get_action_status</option>
            </select>
            <button
              type="button"
              onClick={() => void handleTestMcp()}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Invoke /mcp
            </button>
          </div>
        </div>
        {mcpOutput && (
          <pre className="max-h-56 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-800">
            {mcpOutput}
          </pre>
        )}
      </section>

      {/* Append-Only Audit Trail */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
          <ShieldCheck className="h-4 w-4 text-slate-700" aria-hidden="true" />
          Append-Only Tenant Audit Log ({auditLog.length} recent events)
        </h2>
        <div className="overflow-x-auto max-h-64 overflow-y-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-1.5 pr-3">Timestamp (UTC)</th>
                <th className="py-1.5 pr-3">Actor</th>
                <th className="py-1.5 pr-3">Action</th>
                <th className="py-1.5 pr-3">Resource</th>
                <th className="py-1.5">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
              {auditLog.map((evt) => (
                <tr key={evt.auditId}>
                  <td className="py-1.5 pr-3 text-slate-500 tabular-nums whitespace-nowrap">
                    {evt.createdAt.replace('T', ' ').slice(0, 19)}
                  </td>
                  <td className="py-1.5 pr-3 text-slate-700">{evt.actorId}</td>
                  <td className="py-1.5 pr-3 font-semibold text-slate-900">{evt.action}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{evt.resourceId}</td>
                  <td className="py-1.5 text-slate-600 max-w-md truncate">
                    {JSON.stringify(evt.details)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
