import React, { useState } from 'react';
import { Trash2, Plus, Check, X } from 'lucide-react';
import type {
  KnowledgeGap,
  MemoryProposal,
  Project,
  SavedEvidenceCard,
  SourceDocument,
} from '../core/types';
import { api } from '../lib/api';

interface KnowledgeViewProps {
  project: Project;
  sources: SourceDocument[];
  savedCards: SavedEvidenceCard[];
  knowledgeGaps: KnowledgeGap[];
  memoryProposals: MemoryProposal[];
  onRefreshWorkspace: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export const KnowledgeView: React.FC<KnowledgeViewProps> = ({
  project,
  sources,
  savedCards,
  knowledgeGaps,
  memoryProposals,
  onRefreshWorkspace,
  onNotify,
}) => {
  const [title, setTitle] = useState('');
  const [sourceUri, setSourceUri] = useState('https://docs.acme.example/v4.2/load-test-addendum');
  const [rawText, setRawText] = useState('');
  const [ingestError, setIngestError] = useState<string | null>(null);
  const [memoryContent, setMemoryContent] = useState('');

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault();
    setIngestError(null);
    try {
      const res = await api.ingestSource({
        projectId: project.projectId,
        title,
        kind: sourceUri.startsWith('http') ? 'url' : 'upload',
        sourceUri,
        rawText,
      });
      setTitle('');
      setRawText('');
      await onRefreshWorkspace();
      onNotify(`Ingested ${res.source.title} (${res.chunkCount} section-aware chunks).`);
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : 'Ingestion rejected.');
    }
  };

  const handleDeleteSource = async (src: SourceDocument) => {
    try {
      const res = await api.deleteSource(src.sourceId);
      await onRefreshWorkspace();
      onNotify(
        `Deleted ${src.title}: removed ${res.removedChunkCount} chunks, flagged ${res.flaggedCards} cards & ${res.flaggedMemories} memories, invalidated ${res.invalidatedPlans.length} open plans (T15).`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleProposeMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memoryContent.trim()) return;
    try {
      await api.proposeMemory({
        projectId: project.projectId,
        content: memoryContent.trim(),
        sourceVersionIds: sources.slice(0, 1).map((s) => s.versionId),
      });
      setMemoryContent('');
      await onRefreshWorkspace();
      onNotify('Submitted memory proposal for explicit human review.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Memory proposal failed.');
    }
  };

  const handleReviewMemory = async (proposalId: string, decision: 'approved' | 'rejected') => {
    try {
      await api.reviewMemory(proposalId, decision);
      await onRefreshWorkspace();
      onNotify(`Memory proposal ${decision}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Review failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-900">
          Knowledge Sources, Evidence Cards, Gaps & Memory
        </h1>
        <p className="mt-0.5 text-xs text-slate-500">
          Incremental ingestion with SSRF protection, source-deletion index invalidation (T15),
          version-pinned evidence cards, knowledge gaps, and review-gated durable memory.
        </p>
      </div>

      {/* Sources Table + Ingestion Form */}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="lg:col-span-2 rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900">
            Authorized Tenant Sources ({sources.length})
          </h2>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-2 pr-3">Title & URI</th>
                  <th className="py-2 pr-3">Version / Effective</th>
                  <th className="py-2 pr-3">Flags</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sources.map((src) => (
                  <tr key={src.sourceId}>
                    <td className="py-2.5 pr-3">
                      <p className="font-medium text-slate-900">{src.title}</p>
                      <p className="text-[11px] font-mono text-slate-500">{src.sourceUri}</p>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-600 tabular-nums">
                      {src.versionId} · {src.effectiveDate}
                    </td>
                    <td className="py-2.5 pr-3 text-[11px] text-slate-600">
                      {src.containsPromptInjection
                        ? 'Untrusted / Injection'
                        : src.isOutdated
                          ? 'Superseded'
                          : 'Active'}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void handleDeleteSource(src)}
                        aria-label={`Delete source ${src.title}`}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900">Ingest Document / URL</h2>
          <p className="mt-0.5 text-[11px] text-slate-500">
            SSRF guard blocks localhost, metadata IPs (169.254.169.254), and private CIDRs.
          </p>
          <form onSubmit={(e) => void handleIngest(e)} className="mt-3 space-y-3">
            <div>
              <label htmlFor="ing-title" className="block text-xs font-medium text-slate-700">
                Document Title
              </label>
              <input
                id="ing-title"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Load Test Addendum v4.2"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label htmlFor="ing-uri" className="block text-xs font-medium text-slate-700">
                Source URL (Try http://169.254.169.254 to test SSRF block)
              </label>
              <input
                id="ing-uri"
                required
                value={sourceUri}
                onChange={(e) => setSourceUri(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor="ing-text" className="block text-xs font-medium text-slate-700">
                Markdown / Extracted Text
              </label>
              <textarea
                id="ing-text"
                required
                rows={4}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="## Section 1&#10;Paste policy or incident facts..."
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
            {ingestError && (
              <p role="alert" className="text-xs font-medium text-red-700">
                {ingestError}
              </p>
            )}
            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Ingest & Index Chunks
            </button>
          </form>
        </section>
      </div>

      {/* Saved Evidence Cards, Knowledge Gaps & Memory Proposals */}
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Saved Evidence Cards ({savedCards.length})
          </h2>
          {savedCards.length === 0 ? (
            <p className="text-xs text-slate-500">
              Click &ldquo;Save&rdquo; on any citation in the Evidence Drawer to pin versioned
              evidence here.
            </p>
          ) : (
            savedCards.map((card) => (
              <div
                key={card.cardId}
                className={`rounded-md border p-3 text-xs ${
                  card.flaggedSourceDeleted
                    ? 'border-red-200 bg-red-50/70'
                    : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                <p className="font-semibold text-slate-900">{card.title}</p>
                <p className="mt-0.5 text-[11px] font-mono text-slate-500">
                  {card.citation.sourceVersionId} · {card.citation.chunkId}
                </p>
                {card.flaggedSourceDeleted && (
                  <p className="mt-1 text-[11px] font-semibold text-red-700">
                    Underlying source deleted — card flagged per retention policy (T15).
                  </p>
                )}
                <p className="mt-1.5 text-slate-700">{card.citation.snippet}</p>
              </div>
            ))
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Knowledge-Gap Queue ({knowledgeGaps.length})
          </h2>
          {knowledgeGaps.length === 0 ? (
            <p className="text-xs text-slate-500">
              Queries that abstain with &ldquo;not-found&rdquo; status automatically appear here for
              documentation curation.
            </p>
          ) : (
            knowledgeGaps.map((gap) => (
              <div key={gap.gapId} className="rounded-md border border-slate-200 p-3 text-xs">
                <p className="font-semibold text-slate-900">&ldquo;{gap.query}&rdquo;</p>
                <p className="mt-1 text-slate-600">{gap.reason}</p>
                <p className="mt-1 text-[11px] font-mono text-slate-500">
                  {gap.gapId} · {gap.status}
                </p>
              </div>
            ))
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Reviewed Durable Memory ({memoryProposals.length})
          </h2>
          <form onSubmit={(e) => void handleProposeMemory(e)} className="flex gap-2">
            <input
              type="text"
              value={memoryContent}
              onChange={(e) => setMemoryContent(e.target.value)}
              placeholder="Propose durable fact for review..."
              aria-label="Propose durable memory fact"
              className="flex-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
            />
            <button
              type="submit"
              className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Propose
            </button>
          </form>
          {memoryProposals.map((mem) => (
            <div key={mem.proposalId} className="rounded-md border border-slate-200 p-3 text-xs">
              <p className="text-slate-900">{mem.content}</p>
              <div className="mt-2 flex items-center justify-between text-[11px] font-mono text-slate-500">
                <span>Status: {mem.status}</span>
                {mem.status === 'pending' && (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleReviewMemory(mem.proposalId, 'approved')}
                      aria-label={`Approve memory ${mem.proposalId}`}
                      className="inline-flex items-center gap-0.5 rounded border border-emerald-300 px-2 py-0.5 text-emerald-700 hover:bg-emerald-50"
                    >
                      <Check className="h-3 w-3" aria-hidden="true" />
                      Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReviewMemory(mem.proposalId, 'rejected')}
                      aria-label={`Reject memory ${mem.proposalId}`}
                      className="inline-flex items-center gap-0.5 rounded border border-red-300 px-2 py-0.5 text-red-700 hover:bg-red-50"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                      Reject
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
};
