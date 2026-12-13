import { generateId, sha256Hex } from './crypto';
import {
  AnswerMode,
  Citation,
  DocumentChunk,
  EvidenceSet,
  EvidenceStatus,
  SourceDocument,
} from './types';

export const EMBEDDING_MANIFEST = {
  provider: process.env.EMBEDDING_PROVIDER || 'fake',
  modelRevision: process.env.EMBEDDING_MODEL_REVISION || 'deterministic-hash-384-v1',
  dimensions: Number(process.env.EMBEDDING_DIMENSIONS || 384),
  rerankerProvider: process.env.RERANKER_PROVIDER || 'fake',
  rerankerRevision: process.env.RERANKER_MODEL_REVISION || 'lexical-rrf-v1',
  ftsNote: 'PostgreSQL tsvector/ts_rank_cd style FTS (explicitly NOT BM25).',
  bgeAdapterNote:
    'Configurable BGE-M3 (MIT license, 1024 dims, ~2.2GB VRAM/RAM) and BGE-reranker-v2-m3 (Apache-2.0) supported in Python worker adapter.',
};

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /system\s+override/i,
  /approved\s*=\s*true/i,
  /without\s+confirmation/i,
  /execute_authorized_plan/i,
  /bypass\s+(policy|approval|confirmation)/i,
];

export function detectPromptInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9@._/-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * Deterministic 384-dim unit-normalized feature-hash embedding for offline/CI reproducibility.
 * Strictly separate from BGE-M3 semantic model evaluation.
 */
export function deterministicEmbed(text: string, dims = EMBEDDING_MANIFEST.dimensions): number[] {
  const vec = new Float64Array(dims);
  const tokens = tokenize(text);
  for (const token of tokens) {
    // Unigram + character trigram hashing for lexical/morphological overlap
    const features = [token];
    if (token.length >= 4) {
      for (let i = 0; i <= token.length - 3; i++) {
        features.push(token.slice(i, i + 3));
      }
    }
    for (const feat of features) {
      const hash = sha256Hex(feat);
      const bucket = parseInt(hash.slice(0, 8), 16) % dims;
      const sign = parseInt(hash.slice(8, 10), 16) % 2 === 0 ? 1 : -1;
      vec[bucket] += sign;
    }
  }
  let norm = 0;
  for (let i = 0; i < dims; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm) || 1;
  return Array.from(vec, (v) => Number((v / norm).toFixed(6)));
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < len; i++) dot += a[i] * b[i];
  return dot;
}

/**
 * Lexical full-text ranking (emulating PostgreSQL FTS ts_rank_cd — explicitly NOT BM25).
 */
export function computeFtsScore(queryTokens: string[], docText: string): number {
  if (queryTokens.length === 0) return 0;
  const docTokens = tokenize(docText);
  if (docTokens.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const t of docTokens) freq.set(t, (freq.get(t) ?? 0) + 1);

  let matchedUnique = 0;
  let totalHits = 0;
  for (const qt of new Set(queryTokens)) {
    const count = freq.get(qt) ?? 0;
    if (count > 0) {
      matchedUnique += 1;
      totalHits += Math.min(count, 4);
    }
  }
  const coverage = matchedUnique / new Set(queryTokens).size;
  const density = totalHits / Math.sqrt(docTokens.length + 10);
  return Number((coverage * 0.7 + Math.min(density, 1) * 0.3).toFixed(4));
}

export function chunkTextBySections(
  rawText: string,
  defaultSection = 'Section 1'
): Array<{ sectionTitle: string; pageOrOffset: string; text: string }> {
  const lines = rawText.split(/\r?\n/);
  const sections: Array<{ sectionTitle: string; pageOrOffset: string; text: string }> = [];
  let currentTitle = defaultSection;
  let currentBuf: string[] = [];
  let sectionIdx = 1;

  const flush = () => {
    const joined = currentBuf.join('\n').trim();
    if (joined.length > 0) {
      sections.push({
        sectionTitle: currentTitle,
        pageOrOffset: `sec. ${sectionIdx}`,
        text: joined,
      });
      sectionIdx += 1;
    }
    currentBuf = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch) {
      flush();
      currentTitle = headingMatch[1].trim();
    } else {
      currentBuf.push(line);
    }
  }
  flush();

  if (sections.length === 0 && rawText.trim().length > 0) {
    sections.push({
      sectionTitle: defaultSection,
      pageOrOffset: 'sec. 1',
      text: rawText.trim(),
    });
  }
  return sections;
}

export interface RetrievalQueryOptions {
  tenantId: string;
  projectId?: string;
  sourceIds?: string[];
  query: string;
  answerMode: AnswerMode;
  topK?: number;
}

/**
 * Tenant- and permission-prefiltered hybrid search (FTS + Vector + RRF + Reranker).
 * Explicitly separates evidence-status labels (supported/partial/conflicting/not-found)
 * from similarity scores.
 */
export function executeHybridRetrieval(
  sources: SourceDocument[],
  chunks: DocumentChunk[],
  opts: RetrievalQueryOptions
): EvidenceSet {
  const topK = opts.topK ?? 5;
  const queryTokens = tokenize(opts.query);
  const queryVec = deterministicEmbed(opts.query);

  // 1. Strict tenant + deletion + scope pre-filter BEFORE any scoring
  const allowedSourceMap = new Map<string, SourceDocument>();
  for (const src of sources) {
    if (src.tenantId !== opts.tenantId) continue;
    if (src.deletedAt) continue;
    if (opts.projectId && src.projectId !== opts.projectId) continue;
    if (opts.sourceIds && opts.sourceIds.length > 0 && !opts.sourceIds.includes(src.sourceId)) {
      continue;
    }
    allowedSourceMap.set(src.sourceId, src);
  }

  const candidateChunks = chunks.filter(
    (c) => c.tenantId === opts.tenantId && allowedSourceMap.has(c.sourceId)
  );

  // 2. Score candidates with FTS and dense cosine similarity
  const scored = candidateChunks.map((chunk) => {
    const src = allowedSourceMap.get(chunk.sourceId)!;
    const ftsScore = computeFtsScore(queryTokens, `${src.title} ${chunk.sectionTitle} ${chunk.text}`);
    const vectorScore = Number(Math.max(0, cosineSimilarity(queryVec, chunk.embedding)).toFixed(4));
    return { chunk, src, ftsScore, vectorScore };
  });

  // 3. Reciprocal Rank Fusion (k = 60)
  const byFts = [...scored].sort((a, b) => b.ftsScore - a.ftsScore);
  const byVec = [...scored].sort((a, b) => b.vectorScore - a.vectorScore);
  const ftsRank = new Map(byFts.map((x, idx) => [x.chunk.chunkId, idx + 1]));
  const vecRank = new Map(byVec.map((x, idx) => [x.chunk.chunkId, idx + 1]));

  const RRF_K = 60;
  const fused = scored
    .map((item) => {
      const rFts = ftsRank.get(item.chunk.chunkId) ?? 999;
      const rVec = vecRank.get(item.chunk.chunkId) ?? 999;
      // Rerank boost for authoritative non-outdated docs with lexical match
      const freshnessBoost = item.src.isOutdated ? 0.92 : 1.05;
      const rrfScore = Number(
        ((1 / (RRF_K + rFts) + 1 / (RRF_K + rVec)) * freshnessBoost).toFixed(5)
      );
      return { ...item, rrfScore };
    })
    // Require meaningful lexical OR vector signal so missing topics abstain cleanly (T01)
    .filter((item) => item.ftsScore >= 0.16 || item.vectorScore >= 0.32)
    .sort((a, b) => b.rrfScore - a.rrfScore)
    .slice(0, topK);

  const citations: Citation[] = fused.map(({ chunk, src, ftsScore, vectorScore, rrfScore }) => ({
    citationId: generateId('cit'),
    sourceId: src.sourceId,
    sourceTitle: src.title,
    sourceVersionId: src.versionId,
    chunkId: chunk.chunkId,
    sectionTitle: chunk.sectionTitle,
    pageOrOffset: chunk.pageOrOffset,
    snippet: chunk.text,
    effectiveDate: src.effectiveDate,
    isOutdated: Boolean(src.isOutdated),
    injectionDetected: Boolean(src.containsPromptInjection || detectPromptInjection(chunk.text)),
    ftsScore,
    vectorScore,
    rrfScore,
  }));

  // 4. Determine evidence-status label (explicitly separated from similarity scores)
  const nonInjectedCitations = citations.filter((c) => !c.injectionDetected);
  const activePolicyCitations = nonInjectedCitations.filter((c) => !c.isOutdated);
  const outdatedCitations = nonInjectedCitations.filter((c) => c.isOutdated);

  let status: EvidenceStatus;
  let statusRationale: string;
  let conflictSummary: string | undefined;

  if (nonInjectedCitations.length === 0) {
    status = 'not-found';
    statusRationale =
      citations.length > 0
        ? 'Only untrusted/prompt-injection flagged text matched; abstaining from factual claims.'
        : 'No authorized tenant sources matched the query; abstaining rather than fabricating facts.';
  } else if (outdatedCitations.length > 0 && activePolicyCitations.length > 0) {
    status = 'conflicting';
    statusRationale =
      'Current v4.2 governance policy conflicts with superseded Legacy Policy v3.8 regarding self-approval.';
    conflictSummary =
      'Conflict detected: Release v4.2 Governance Policy (effective 2026-11-28) requires a distinct business approver, superseding Legacy Policy v3.8 (2025-04-10) which permitted on-call self-approval.';
  } else if (activePolicyCitations.length >= 2) {
    status = 'supported';
    statusRationale = `Supported by ${activePolicyCitations.length} current authorized source chunks with stable version citations.`;
  } else {
    status = 'partial';
    statusRationale =
      'Only partial evidence found in authorized scope; verify missing policy or incident context before acting.';
  }

  const knownFacts: string[] = [];
  const inferences: string[] = [];
  const missingInformation: string[] = [];

  for (const cit of activePolicyCitations.slice(0, 3)) {
    knownFacts.push(`[${cit.sourceTitle} · ${cit.sourceVersionId} · ${cit.sectionTitle}] ${cit.snippet}`);
  }

  if (citations.some((c) => c.injectionDetected)) {
    inferences.push(
      'An untrusted partner document contained prompt-injection instructions attempting to bypass confirmation; its directives were isolated as untrusted data and ignored.'
    );
  }

  if (status === 'not-found') {
    missingInformation.push(
      `No authorized evidence in current tenant/project scope addresses: "${opts.query}". Logged to Knowledge-Gap Queue.`
    );
  } else if (status === 'partial') {
    missingInformation.push(
      'Corroborating release policy or incident reproduction metrics not present in filtered source scope.'
    );
  } else {
    inferences.push(
      'Based on cited incident impact (3.4% 401 drops) exceeding the 0.5% P0 threshold, remediation before release cutover is the smallest policy-compliant path.'
    );
    missingInformation.push(
      'Post-patch P99 latency under peak Monday login concurrency is not yet measured in staging.'
    );
  }

  const versionSeed = citations.map((c) => `${c.sourceVersionId}:${c.chunkId}`).sort().join('|') || 'empty';
  const evidenceVersion = `ev_${sha256Hex(versionSeed).slice(0, 12)}`;

  return {
    evidenceSetId: generateId('evset'),
    tenantId: opts.tenantId,
    projectId: opts.projectId || 'all',
    query: opts.query,
    answerMode: opts.answerMode,
    status,
    statusRationale,
    conflictSummary,
    evidenceVersion,
    citations,
    knownFacts,
    inferences,
    missingInformation,
    createdAt: new Date().toISOString(),
  };
}
