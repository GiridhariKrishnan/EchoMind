import React, { useState } from 'react';
import { BookmarkPlus, Copy, Check, ShieldAlert, AlertTriangle, FileText } from 'lucide-react';
import type { EvidenceSet, SourceDocument } from '../core/types';
import { api } from '../lib/api';

interface EvidenceDrawerProps {
  evidenceSet: EvidenceSet | null;
  sources: SourceDocument[];
  selectedSourceIds: string[];
  onToggleSourceScope: (sourceId: string) => void;
  onCardSaved: () => void;
  onNotify: (msg: string) => void;
}

const STATUS_STYLE: Record<EvidenceSet['status'], { label: string; color: string }> = {
  supported: { label: 'Supported', color: 'text-emerald-700' },
  partial: { label: 'Partial Evidence', color: 'text-amber-700' },
  conflicting: { label: 'Conflicting Sources', color: 'text-red-700' },
  'not-found': { label: 'Not Found (Abstained)', color: 'text-slate-600' },
};

export const EvidenceDrawer: React.FC<EvidenceDrawerProps> = ({
  evidenceSet,
  sources,
  selectedSourceIds,
  onToggleSourceScope,
  onCardSaved,
  onNotify,
}) => {
  const [exportedMd, setExportedMd] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const handleSaveCard = async (citationId: string) => {
    if (!evidenceSet) return;
    try {
      await api.saveEvidenceCard({ evidenceSetId: evidenceSet.evidenceSetId, citationId });
      onCardSaved();
      onNotify('Saved version-pinned evidence card.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save card.');
    }
  };

  const handleExport = async () => {
    if (!evidenceSet) return;
    try {
      const { markdown } = await api.exportEvidenceMarkdown(evidenceSet.evidenceSetId);
      setExportedMd(markdown);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleCopyMd = async () => {
    if (!exportedMd) return;
    try {
      await navigator.clipboard.writeText(exportedMd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify('Clipboard unavailable; copy directly from the export box.');
    }
  };

  return (
    <aside
      aria-label="Evidence Drawer"
      className="flex h-full flex-col border-l border-slate-200 bg-white"
    >
      <div className="border-b border-slate-200 px-5 py-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Evidence Drawer</h2>
          {evidenceSet && (
            <button
              type="button"
              onClick={() => void handleExport()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              Export Cited MD
            </button>
          )}
        </div>
        <p className="mt-1 text-xs text-slate-500">
          Hybrid FTS + vector RRF · tenant-prefiltered before exposure
        </p>
      </div>

      {/* Source Scope Selector (Enhancement #1) */}
      <div className="border-b border-slate-200 px-5 py-3">
        <p className="text-xs font-medium text-slate-700">
          Source Scope Filter ({sources.length})
        </p>
        <div className="mt-2 space-y-1.5 max-h-36 overflow-y-auto">
          {sources.map((src) => {
            const checked =
              selectedSourceIds.length === 0 || selectedSourceIds.includes(src.sourceId);
            return (
              <label
                key={src.sourceId}
                className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggleSourceScope(src.sourceId)}
                  className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span className="leading-snug">
                  <span className="font-medium text-slate-800">{src.title}</span>
                  <span className="block text-[11px] text-slate-500 font-mono tabular-nums">
                    {src.versionId} · {src.effectiveDate}
                    {src.isOutdated ? ' · Superseded' : ''}
                    {src.containsPromptInjection ? ' · Untrusted' : ''}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </div>

      {/* Evidence Status & Citations */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {!evidenceSet ? (
          <div className="rounded-md border border-dashed border-slate-200 p-4 text-xs text-slate-500">
            Run a release-blocker triage query to inspect versioned source chunks, evidence status,
            conflicts, and missing information.
          </div>
        ) : (
          <>
            <div className="space-y-1.5 border-b border-slate-200 pb-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-500">Evidence Status</span>
                <span className={`font-semibold ${STATUS_STYLE[evidenceSet.status].color}`}>
                  {STATUS_STYLE[evidenceSet.status].label}
                </span>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                {evidenceSet.statusRationale}
              </p>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                Version {evidenceSet.evidenceVersion} · Mode: {evidenceSet.answerMode} ·{' '}
                {evidenceSet.citations.length} chunks
              </div>
            </div>

            {evidenceSet.conflictSummary && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Policy Conflict Detected
                </div>
                <p className="mt-1 leading-relaxed">{evidenceSet.conflictSummary}</p>
              </div>
            )}

            {evidenceSet.missingInformation.length > 0 && (
              <div className="space-y-1">
                <h3 className="text-xs font-semibold text-slate-800">Missing / Unknowns</h3>
                <ul className="space-y-1 text-xs text-slate-600 list-disc pl-4">
                  {evidenceSet.missingInformation.map((m, idx) => (
                    <li key={idx}>{m}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-3">
              <h3 className="text-xs font-semibold text-slate-800">Versioned Citations</h3>
              {evidenceSet.citations.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No matching chunks in authorized scope. Logged to Knowledge-Gap Queue.
                </p>
              ) : (
                evidenceSet.citations.map((cit) => (
                  <div
                    key={cit.citationId}
                    className={`rounded-md border p-3 text-xs ${
                      cit.injectionDetected
                        ? 'border-red-200 bg-red-50/70'
                        : 'border-slate-200 bg-slate-50/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-slate-900">{cit.sourceTitle}</p>
                        <p className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                          {cit.sourceVersionId} · {cit.chunkId} · {cit.pageOrOffset}
                        </p>
                      </div>
                      {!cit.injectionDetected && (
                        <button
                          type="button"
                          onClick={() => void handleSaveCard(cit.citationId)}
                          aria-label={`Save evidence card for ${cit.sourceTitle}`}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 shrink-0"
                        >
                          <BookmarkPlus className="h-3 w-3" aria-hidden="true" />
                          Save
                        </button>
                      )}
                    </div>

                    {cit.injectionDetected && (
                      <div className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-red-700">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        Prompt-Injection Isolated as Untrusted Data (Directives Ignored)
                      </div>
                    )}

                    <p className="mt-2 text-slate-700 leading-relaxed">{cit.snippet}</p>
                    <p className="mt-2 text-[11px] text-slate-500 font-mono tabular-nums">
                      {cit.sectionTitle} · Effective {cit.effectiveDate} · FTS {cit.ftsScore} · Vec{' '}
                      {cit.vectorScore} · RRF {cit.rrfScore}
                    </p>
                  </div>
                ))
              )}
            </div>

            {exportedMd && (
              <div className="space-y-2 border-t border-slate-200 pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800">Cited Markdown Export</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyMd()}
                    className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
                <textarea
                  readOnly
                  value={exportedMd}
                  rows={8}
                  aria-label="Exported cited markdown"
                  className="w-full rounded-md border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] text-slate-800"
                />
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
