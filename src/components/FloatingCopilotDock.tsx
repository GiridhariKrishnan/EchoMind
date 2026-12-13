import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ChevronUp,
  Cloud,
  Copy,
  Edit2,
  GripVertical,
  LogIn,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Radio,
  Send,
  ShieldAlert,
  VolumeX,
} from 'lucide-react';
import type { AnswerMode, EvidenceSet } from '../core/types';
import type { LiveConnectionState } from '../hooks/useLiveAudio';
import { api } from '../lib/api';

interface FloatingCopilotDockProps {
  liveState: LiveConnectionState;
  micActive: boolean;
  muted: boolean;
  liveNotice: string;
  liveHeardText: string;
  liveVoiceOutput: string;
  answerMode: AnswerMode;
  searching: boolean;
  activeEvidence: EvidenceSet | null;
  latestAnswer: string | null;
  latestUserTurnId: string | null;
  latestUserQuery: string | null;
  pendingApprovalsCount: number;
  googleEmail: string | null;
  googleAuthBusy: boolean;
  queryInput: string;
  onQueryInputChange: (val: string) => void;
  onChangeAnswerMode: (mode: AnswerMode) => void;
  onConnectLive: () => void;
  onDisconnectLive: () => void;
  onToggleMute: () => void;
  onSendBargeIn: () => void;
  onRunQuery: (overrideText?: string, overrideMode?: AnswerMode) => Promise<void>;
  onCorrectLatestTurn: (turnId: string, correctedText: string) => Promise<void>;
  onGoogleSignIn: () => void;
  onExpandFull: (tab?: 'triage' | 'approvals' | 'knowledge' | 'feedback' | 'admin') => void;
  onCardSaved: () => void;
  onNotify: (msg: string) => void;
}

const STATUS_META: Record<EvidenceSet['status'], { label: string; tone: string }> = {
  supported: { label: 'Supported', tone: 'text-emerald-700' },
  partial: { label: 'Partial Evidence', tone: 'text-amber-700' },
  conflicting: { label: 'Conflicting Sources', tone: 'text-red-700' },
  'not-found': { label: 'Not Found (Abstained)', tone: 'text-slate-600' },
};

const QUICK_CALL_SAMPLES = [
  'Can an on-call engineer self-approve the v4.2 auth hotfix?',
  'What is the P0 401 threshold and owner for INC-2026-1148?',
  'When is the v4.2 code freeze and production cutover?',
];

export const FloatingCopilotDock: React.FC<FloatingCopilotDockProps> = ({
  liveState,
  micActive,
  muted,
  liveNotice,
  liveHeardText,
  liveVoiceOutput,
  answerMode,
  searching,
  activeEvidence,
  latestAnswer,
  latestUserTurnId,
  latestUserQuery,
  pendingApprovalsCount,
  googleEmail,
  googleAuthBusy,
  queryInput,
  onQueryInputChange,
  onChangeAnswerMode,
  onConnectLive,
  onDisconnectLive,
  onToggleMute,
  onSendBargeIn,
  onRunQuery,
  onCorrectLatestTurn,
  onGoogleSignIn,
  onExpandFull,
  onCardSaved,
  onNotify,
}) => {
  const dockRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    if (typeof window === 'undefined') return { x: 24, y: 20 };
    try {
      const saved = window.localStorage.getItem('echomind_dock_pos');
      if (saved) {
        const parsed = JSON.parse(saved) as { x: number; y: number };
        if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
          return {
            x: Math.max(12, Math.min(window.innerWidth - 360, parsed.x)),
            y: Math.max(12, Math.min(window.innerHeight - 80, parsed.y)),
          };
        }
      }
    } catch {
      // ignore storage errors
    }
    return { x: Math.max(16, Math.round((window.innerWidth - 620) / 2)), y: 20 };
  });

  const dragRef = useRef<{
    active: boolean;
    pointerId: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  const [promptOpen, setPromptOpen] = useState(false);
  const [resultExpanded, setResultExpanded] = useState(false);
  const [editingHeard, setEditingHeard] = useState(false);
  const [editText, setEditText] = useState('');
  const [copiedMd, setCopiedMd] = useState(false);

  const isConnected = liveState === 'connected_live' || liveState === 'connected_mock';

  // Auto-open the compact reference drawer whenever an answer arrives or live audio hears speech
  useEffect(() => {
    if (latestAnswer || activeEvidence || liveHeardText || liveVoiceOutput || searching) {
      setResultExpanded(true);
    }
  }, [latestAnswer, activeEvidence, liveHeardText, liveVoiceOutput, searching]);

  // Keep dock inside viewport on window resize
  useEffect(() => {
    const onResize = () => {
      setPos((prev) => {
        const width = dockRef.current?.offsetWidth ?? 540;
        return {
          x: Math.max(12, Math.min(Math.max(12, window.innerWidth - width - 12), prev.x)),
          y: Math.max(12, Math.min(Math.max(12, window.innerHeight - 68), prev.y)),
        };
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      pointerId: e.pointerId,
      offsetX: e.clientX - pos.x,
      offsetY: e.clientY - pos.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current?.active || dragRef.current.pointerId !== e.pointerId) return;
    const width = dockRef.current?.offsetWidth ?? 540;
    const nextX = Math.max(
      12,
      Math.min(Math.max(12, window.innerWidth - width - 12), e.clientX - dragRef.current.offsetX)
    );
    const nextY = Math.max(
      12,
      Math.min(Math.max(12, window.innerHeight - 68), e.clientY - dragRef.current.offsetY)
    );
    setPos({ x: nextX, y: nextY });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
      window.localStorage.setItem('echomind_dock_pos', JSON.stringify(pos));
    } catch {
      // ignore
    }
  };

  const handleModeClick = (mode: AnswerMode) => {
    onChangeAnswerMode(mode);
    // If there is already a live or typed question, immediately refresh the result in the new mode
    const activeQuery = latestUserQuery || liveHeardText;
    if (activeQuery && (resultExpanded || isConnected)) {
      void onRunQuery(activeQuery, mode);
    }
  };

  const handleSaveCard = async (citationId: string) => {
    if (!activeEvidence) return;
    try {
      await api.saveEvidenceCard({ evidenceSetId: activeEvidence.evidenceSetId, citationId });
      onCardSaved();
      onNotify('Saved version-pinned evidence card.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save card.');
    }
  };

  const handleCopyCitedMd = async () => {
    if (!activeEvidence) return;
    try {
      const { markdown } = await api.exportEvidenceMarkdown(activeEvidence.evidenceSetId);
      await navigator.clipboard.writeText(markdown);
      setCopiedMd(true);
      setTimeout(() => setCopiedMd(false), 1800);
    } catch {
      onNotify('Expand workbench to view/copy full Markdown export.');
    }
  };

  const hasResultPanel =
    resultExpanded &&
    (Boolean(latestAnswer) ||
      Boolean(activeEvidence) ||
      Boolean(liveHeardText) ||
      Boolean(liveVoiceOutput) ||
      searching);

  return (
    <div
      ref={dockRef}
      style={{ transform: `translate3d(${pos.x}px, ${pos.y}px, 0)` }}
      className="fixed left-0 top-0 z-50 select-none"
      aria-label="EchoMind floating meeting copilot"
    >
      {/* Level 1: Minimal Floating Functional Button Bar */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-300/90 bg-white/95 p-1.5 shadow-lg backdrop-blur-md">
        {/* Draggable Grip Handle */}
        <div
          role="button"
          tabIndex={0}
          aria-label="Drag EchoMind bar anywhere on screen"
          title="Drag anywhere on screen"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-grab active:cursor-grabbing touch-none"
        >
          <GripVertical className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="font-display text-xs font-bold tracking-tight text-slate-900">
            EchoMind
          </span>
          {isConnected && (
            <span
              className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse"
              title="Listening live"
            />
          )}
        </div>

        <div className="h-5 w-px bg-slate-200" aria-hidden="true" />

        {/* Live Audio Controls */}
        {!isConnected ? (
          <button
            type="button"
            disabled={liveState === 'connecting'}
            onClick={onConnectLive}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {liveState === 'connecting' ? 'Connecting...' : 'Connect Live Audio'}
          </button>
        ) : (
          <div className="flex items-center gap-1">
            <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 whitespace-nowrap">
              <Radio className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {liveState === 'connected_live' ? 'Live' : 'Mock Live'}
            </span>
            <button
              type="button"
              onClick={onToggleMute}
              title={muted ? 'Unmute microphone' : 'Mute microphone'}
              aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              {muted ? (
                <MicOff className="h-3.5 w-3.5 text-red-600" aria-hidden="true" />
              ) : (
                <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={onSendBargeIn}
              title="Interrupt playback (barge-in)"
              aria-label="Interrupt playback"
              className="inline-flex items-center justify-center rounded-lg border border-amber-300 bg-amber-50 p-1.5 text-amber-900 hover:bg-amber-100 cursor-pointer"
            >
              <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onDisconnectLive}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              Stop
            </button>
          </div>
        )}

        <div className="h-5 w-px bg-slate-200" aria-hidden="true" />

        {/* Answer Mode Buttons (Quick / Explain / Compare / Evidence-Only) */}
        <div
          role="group"
          aria-label="Floating answer mode selector"
          className="inline-flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5"
        >
          {(['quick', 'explain', 'compare', 'evidence-only'] as AnswerMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => handleModeClick(mode)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                answerMode === mode
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {mode === 'evidence-only' ? 'Evidence' : mode}
            </button>
          ))}
        </div>

        <div className="h-5 w-px bg-slate-200" aria-hidden="true" />

        {/* Quick Ask / Type Toggle */}
        <button
          type="button"
          onClick={() => setPromptOpen((v) => !v)}
          aria-expanded={promptOpen}
          title="Ask or simulate heard call question"
          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
            promptOpen
              ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Ask
        </button>

        {/* Google Account Compact Button */}
        {googleEmail ? (
          <button
            type="button"
            onClick={() => onExpandFull('triage')}
            title={`Signed in with Google (${googleEmail}) · Firestore sync active`}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Cloud className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Synced
          </button>
        ) : (
          <button
            type="button"
            disabled={googleAuthBusy}
            onClick={onGoogleSignIn}
            title="Sign in with Google for cloud sync"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Google
          </button>
        )}

        {/* Expand to Full Enterprise Workbench */}
        <button
          type="button"
          onClick={() => onExpandFull('triage')}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Maximize2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Expand
          {pendingApprovalsCount > 0 && (
            <span className="ml-0.5 rounded bg-indigo-500 px-1.5 py-0.5 text-[10px] font-mono leading-none">
              {pendingApprovalsCount}
            </span>
          )}
        </button>
      </div>

      {/* Optional Inline Quick Prompt (Compact, Non-Blocking) */}
      {promptOpen && (
        <div className="mt-2 w-[min(600px,calc(100vw-24px))] rounded-xl border border-slate-300/90 bg-white/95 p-3 shadow-lg backdrop-blur-md space-y-2.5 select-text">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPromptOpen(false);
              void onRunQuery();
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              aria-label="Floating quick triage prompt"
              value={queryInput}
              onChange={(e) => onQueryInputChange(e.target.value)}
              placeholder="Ask or paste a question heard on your call..."
              className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={searching}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              {searching ? 'Checking...' : 'Answer'}
            </button>
          </form>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-slate-500">Test call questions:</span>
            {QUICK_CALL_SAMPLES.map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => {
                  onQueryInputChange(sample);
                  setPromptOpen(false);
                  void onRunQuery(sample);
                }}
                className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] text-slate-700 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-900 text-left cursor-pointer"
              >
                {sample}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Level 2: Compact Non-Blocking Live Answer / Reference Popout */}
      {hasResultPanel && (
        <div
          aria-label="Live reference result"
          className="mt-2 flex max-h-[min(460px,calc(100vh-140px))] w-[min(600px,calc(100vw-24px))] flex-col rounded-xl border border-slate-300/90 bg-white/95 shadow-xl backdrop-blur-md overflow-hidden select-text"
        >
          {/* Compact Pinned Header */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/90 px-3.5 py-2">
            <div className="flex items-center gap-2 min-w-0 text-xs">
              <span className="font-semibold text-slate-900 capitalize">{answerMode} Result</span>
              {activeEvidence && (
                <span className={`font-semibold ${STATUS_META[activeEvidence.status].tone}`}>
                  · {STATUS_META[activeEvidence.status].label}
                </span>
              )}
              {searching && (
                <span className="text-indigo-600 font-mono text-[11px]">· Updating...</span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {activeEvidence && (
                <button
                  type="button"
                  onClick={() => void handleCopyCitedMd()}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  {copiedMd ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-600" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      Cite MD
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => setResultExpanded(false)}
                aria-label="Collapse live answer panel"
                title="Hide result card (keep floating bar)"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                Hide
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            {/* Live Heard Transcript + Inline Correction (R03) */}
            {(liveHeardText || latestUserQuery) && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span className="font-semibold text-slate-700">
                    {liveHeardText ? 'Heard Live on Audio' : 'Active Question'}
                  </span>
                  {latestUserTurnId && !editingHeard && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditText(latestUserQuery || liveHeardText);
                        setEditingHeard(true);
                      }}
                      className="inline-flex items-center gap-1 font-medium text-indigo-700 hover:underline cursor-pointer"
                    >
                      <Edit2 className="h-3 w-3" aria-hidden="true" />
                      Correct Transcript
                    </button>
                  )}
                </div>
                {editingHeard && latestUserTurnId ? (
                  <div className="mt-1.5 flex gap-1.5">
                    <input
                      type="text"
                      aria-label="Correct live transcript"
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      className="flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        await onCorrectLatestTurn(latestUserTurnId, editText);
                        setEditingHeard(false);
                      }}
                      className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white cursor-pointer"
                    >
                      Re-run
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingHeard(false)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <p className="mt-1 text-slate-800">{liveHeardText || latestUserQuery}</p>
                )}
              </div>
            )}

            {/* Policy Conflict Banner */}
            {activeEvidence?.conflictSummary && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-950 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
                <div>
                  <span className="font-semibold">Policy Conflict: </span>
                  {activeEvidence.conflictSummary}
                </div>
              </div>
            )}

            {/* Grounded Answer */}
            {latestAnswer && (
              <div className="rounded-lg border border-indigo-100 bg-indigo-50/40 px-3.5 py-2.5 text-slate-900 leading-relaxed whitespace-pre-line">
                {latestAnswer}
              </div>
            )}

            {/* Streaming Live Voice Output Transcript (if Gemini Live is speaking) */}
            {liveVoiceOutput && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-[11px] text-emerald-950">
                <span className="font-semibold">Live Voice Response: </span>
                {liveVoiceOutput}
              </div>
            )}

            {/* Compact Versioned Citations */}
            {activeEvidence && activeEvidence.citations.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600">
                  Referenced Evidence ({activeEvidence.citations.length})
                </div>
                {activeEvidence.citations.slice(0, 4).map((cit) => (
                  <div
                    key={cit.citationId}
                    className={`rounded-lg border px-3 py-2 ${
                      cit.injectionDetected
                        ? 'border-red-200 bg-red-50/70'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold text-slate-900">{cit.sourceTitle}</span>
                        <span className="ml-1.5 font-mono text-[10px] text-slate-500">
                          {cit.sourceVersionId} · {cit.pageOrOffset}
                        </span>
                      </div>
                      {!cit.injectionDetected && (
                        <button
                          type="button"
                          onClick={() => void handleSaveCard(cit.citationId)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100 shrink-0 cursor-pointer"
                        >
                          <BookmarkPlus className="h-3 w-3" aria-hidden="true" />
                          Save
                        </button>
                      )}
                    </div>
                    {cit.injectionDetected && (
                      <div className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-red-700">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        Prompt-Injection Isolated as Data
                      </div>
                    )}
                    <p className="mt-1 text-[11px] text-slate-600 leading-relaxed">{cit.snippet}</p>
                  </div>
                ))}
              </div>
            )}

          </div>

          {/* Pinned Footer: Escalate to Full Action / Approval Workbench */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/90 px-3.5 py-2 text-[11px] text-slate-500">
            <span className="truncate">
              {micActive
                ? 'Listening on mic · Switch Quick/Explain/Compare anytime'
                : liveNotice}
            </span>
            <button
              type="button"
              onClick={() => onExpandFull('triage')}
              className="font-semibold text-indigo-700 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Open Plan &amp; Approvals -&gt;
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
