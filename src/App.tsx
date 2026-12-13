import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckSquare,
  Cloud,
  Edit2,
  LogIn,
  LogOut,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Radio,
  RotateCcw,
  Send,
  Settings,
  Sliders,
  VolumeX,
} from 'lucide-react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import type { ActionPlan, AnswerMode, EvidenceSet } from './core/types';
import { ActionWorkflowPanel } from './components/ActionWorkflowPanel';
import { AdminView } from './components/AdminView';
import { ApprovalsView } from './components/ApprovalsView';
import { EvidenceDrawer } from './components/EvidenceDrawer';
import { FeedbackView } from './components/FeedbackView';
import { FloatingCopilotDock } from './components/FloatingCopilotDock';
import { KnowledgeView } from './components/KnowledgeView';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { useLiveAudio } from './hooks/useLiveAudio';
import { api, FixtureUserSummary, WorkspaceSnapshot } from './lib/api';
import {
  auth,
  type CloudSyncSummary,
  type DemoPersona,
  ensureUserWorkspace,
  loadCloudSyncSummary,
  signInWithGoogle,
  signOutGoogle,
  syncActionPlanToCloud,
  syncFeedbackToCloud,
  syncKnowledgeGapToCloud,
  syncSavedCardToCloud,
} from './lib/firebase';

type NavTab = 'triage' | 'approvals' | 'knowledge' | 'feedback' | 'admin';

interface ConversationTurn {
  turnId: string;
  revision: number;
  role: 'user' | 'assistant';
  text: string;
  channel: 'voice' | 'text' | 'transcript_correction';
  evidenceSetId?: string;
}

const CONVERSATION_ID = 'conv_release_42';

export default function App() {
  const [workbenchExpanded, setWorkbenchExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>('triage');
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [demoPersona, setDemoPersona] = useState<DemoPersona>('requester');
  const [cloudSummary, setCloudSummary] = useState<CloudSyncSummary | null>(null);
  const [googleAuthBusy, setGoogleAuthBusy] = useState(false);
  const [fixtureUsers, setFixtureUsers] = useState<FixtureUserSummary[]>([]);
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [answerMode, setAnswerMode] = useState<AnswerMode>('explain');
  const [queryInput, setQueryInput] = useState(
    'Triage the authentication blocker for the next release and prepare the remediation and approval.'
  );
  const [liveHeardText, setLiveHeardText] = useState('');
  const [liveVoiceOutput, setLiveVoiceOutput] = useState('');
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [editingTurnId, setEditingTurnId] = useState<string | null>(null);
  const [editTurnText, setEditTurnText] = useState('');
  const [activeEvidence, setActiveEvidence] = useState<EvidenceSet | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);

  const syncedSignaturesRef = useRef<Map<string, string>>(new Map());
  const googleUserRef = useRef<User | null>(null);
  googleUserRef.current = googleUser;

  const liveHeardBufferRef = useRef('');
  const liveHeardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const executeQueryRef = useRef<
    ((overrideText?: string, overrideMode?: AnswerMode, fromLiveVoice?: boolean) => Promise<void>) | null
  >(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 5500);
  }, []);

  const flushLiveHeardQuery = useCallback(() => {
    if (liveHeardTimerRef.current) {
      clearTimeout(liveHeardTimerRef.current);
      liveHeardTimerRef.current = null;
    }
    const text = liveHeardBufferRef.current.trim();
    if (text.length < 4) return;
    liveHeardBufferRef.current = '';
    setQueryInput(text);
    void executeQueryRef.current?.(text, undefined, true);
  }, []);

  const liveAudio = useLiveAudio({
    onInputTranscript: (chunk) => {
      const combined = `${liveHeardBufferRef.current} ${chunk}`.trim();
      liveHeardBufferRef.current = combined;
      setLiveHeardText(combined);
      setQueryInput(combined);
      if (liveHeardTimerRef.current) clearTimeout(liveHeardTimerRef.current);
      liveHeardTimerRef.current = setTimeout(() => {
        flushLiveHeardQuery();
      }, 1100);
    },
    onOutputTranscript: (chunk) => {
      setLiveVoiceOutput((prev) => `${prev} ${chunk}`.trim().slice(-600));
    },
    onTurnComplete: () => {
      flushLiveHeardQuery();
    },
    onInterrupted: () => {
      setLiveVoiceOutput('');
      notify('Barge-in received: playback queue flushed.');
    },
  });

  const syncWorkspaceToFirestore = useCallback(async (uid: string, snap: WorkspaceSnapshot) => {
    const sigs = syncedSignaturesRef.current;
    let wroteAny = false;

    for (const plan of snap.actionPlans) {
      const approval = snap.approvalRequests.find((a) => a.planId === plan.planId);
      const rawStatus = approval?.status ?? 'not_requested';
      const approvalStatus: 'not_requested' | 'pending' | 'approved' | 'rejected' =
        rawStatus === 'invalidated' ? 'not_requested' : rawStatus;
      const sig = `${plan.revision}:${plan.state}:${approvalStatus}:${plan.updatedAt}`;
      if (sigs.get(`plan:${plan.planId}`) !== sig) {
        await syncActionPlanToCloud(uid, plan, approvalStatus);
        sigs.set(`plan:${plan.planId}`, sig);
        wroteAny = true;
      }
    }

    for (const card of snap.savedCards) {
      const sig = `${card.flaggedSourceDeleted}:${card.title}`;
      if (sigs.get(`card:${card.cardId}`) !== sig) {
        await syncSavedCardToCloud(uid, card);
        sigs.set(`card:${card.cardId}`, sig);
        wroteAny = true;
      }
    }

    for (const gap of snap.knowledgeGaps) {
      const sig = `${gap.status}:${gap.query}`;
      if (sigs.get(`gap:${gap.gapId}`) !== sig) {
        await syncKnowledgeGapToCloud(uid, gap);
        sigs.set(`gap:${gap.gapId}`, sig);
        wroteAny = true;
      }
    }

    for (const fb of snap.feedbackEvents) {
      const sig = `${fb.triageStatus}:${fb.severity}`;
      if (sigs.get(`fb:${fb.feedbackEventId}`) !== sig) {
        await syncFeedbackToCloud(uid, fb);
        sigs.set(`fb:${fb.feedbackEventId}`, sig);
        wroteAny = true;
      }
    }

    if (wroteAny) {
      const summary = await loadCloudSyncSummary(uid);
      setCloudSummary(summary);
    }
  }, []);

  const refreshWorkspace = useCallback(async () => {
    const snap = await api.getWorkspace();
    setWorkspace(snap);
    setSelectedProjectId((prev) =>
      snap.projects.some((p) => p.projectId === prev)
        ? prev
        : snap.projects[0]?.projectId || ''
    );
    const activeGoogle = googleUserRef.current;
    if (activeGoogle) {
      try {
        await syncWorkspaceToFirestore(activeGoogle.uid, snap);
      } catch (err) {
        notify(
          err instanceof Error
            ? `Cloud sync warning: ${err.message.slice(0, 140)}`
            : 'Cloud sync encountered an error.'
        );
      }
    }
  }, [syncWorkspaceToFirestore, notify]);

  const authenticateWithGoogleSession = useCallback(
    async (user: User, persona: DemoPersona, projectId = 'proj_acme_auth') => {
      const idToken = await user.getIdToken();
      await api.googleLogin(idToken, persona);
      await ensureUserWorkspace(user, persona, projectId);
      const summary = await loadCloudSyncSummary(user.uid);
      setCloudSummary(summary);
      await refreshWorkspace();
    },
    [refreshWorkspace]
  );

  const handleGoogleSignIn = useCallback(async () => {
    setGoogleAuthBusy(true);
    try {
      const user = await signInWithGoogle();
      setGoogleUser(user);
      await authenticateWithGoogleSession(user, demoPersona, selectedProjectId || 'proj_acme_auth');
      notify(`Signed in with Google (${user.email || user.displayName}). Cloud sync active.`);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Google Sign-In was canceled or failed.');
    } finally {
      setGoogleAuthBusy(false);
    }
  }, [authenticateWithGoogleSession, demoPersona, selectedProjectId, notify]);

  const handleGoogleSignOut = useCallback(async () => {
    setGoogleAuthBusy(true);
    try {
      await signOutGoogle();
      setGoogleUser(null);
      setCloudSummary(null);
      syncedSignaturesRef.current.clear();
      await api.devLogin('usr_acme_alice');
      await refreshWorkspace();
      notify('Signed out of Google account; reverted to local demo mode.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Sign-out failed.');
    } finally {
      setGoogleAuthBusy(false);
    }
  }, [refreshWorkspace, notify]);

  const handleSwitchDemoPersona = useCallback(
    async (nextPersona: DemoPersona) => {
      setDemoPersona(nextPersona);
      if (!googleUser) return;
      setGoogleAuthBusy(true);
      try {
        await authenticateWithGoogleSession(
          googleUser,
          nextPersona,
          selectedProjectId || 'proj_acme_auth'
        );
        notify(`Switched Google demo role to ${nextPersona}.`);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Role switch failed.');
      } finally {
        setGoogleAuthBusy(false);
      }
    },
    [googleUser, authenticateWithGoogleSession, selectedProjectId, notify]
  );

  const loginAsFixtureUser = useCallback(
    async (userId: string) => {
      // If signed in with Google and ApprovalsView clicks "Switch to Approver", switch Google persona
      if (googleUser && userId === 'usr_acme_bob') {
        await handleSwitchDemoPersona('approver');
        return;
      }
      setLoading(true);
      try {
        await api.devLogin(userId);
        await refreshWorkspace();
        setSelectedSourceIds([]);
        setActiveEvidence(null);
        setSelectedPlanId(null);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Sign-in failed.');
      } finally {
        setLoading(false);
      }
    },
    [googleUser, handleSwitchDemoPersona, refreshWorkspace, notify]
  );

  useEffect(() => {
    let active = true;
    let initialized = false;

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!active) return;
      try {
        const res = await api.getFixtureIdentities().catch(() => ({ users: [] as FixtureUserSummary[] }));
        if (!active) return;
        setFixtureUsers(res.users);

        if (fbUser) {
          setGoogleUser(fbUser);
          await authenticateWithGoogleSession(fbUser, 'requester', 'proj_acme_auth');
        } else if (!initialized) {
          await api.devLogin('usr_acme_alice');
          await refreshWorkspace();
        }
        initialized = true;
      } catch (err) {
        if (!initialized) {
          try {
            await api.devLogin('usr_acme_alice');
            await refreshWorkspace();
          } catch {
            // Surface primary error below
          }
        }
        notify(err instanceof Error ? err.message : 'Failed to initialize workspace.');
      } finally {
        if (active) setLoading(false);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [authenticateWithGoogleSession, refreshWorkspace, notify]);

  const currentProject = useMemo(
    () =>
      workspace?.projects.find((p) => p.projectId === selectedProjectId) ??
      workspace?.projects[0] ??
      null,
    [workspace, selectedProjectId]
  );

  const currentDecision = useMemo(
    () =>
      workspace?.decisions.find((d) => d.projectId === currentProject?.projectId) ??
      workspace?.decisions[0] ??
      null,
    [workspace, currentProject]
  );

  const activePlan = useMemo(
    () =>
      workspace?.actionPlans.find((p) => p.planId === selectedPlanId) ??
      workspace?.actionPlans[0] ??
      null,
    [workspace, selectedPlanId]
  );

  const activeReadback = useMemo(
    () =>
      activePlan?.activeReadbackId
        ? workspace?.readbacks.find((r) => r.readbackId === activePlan.activeReadbackId) ?? null
        : null,
    [workspace, activePlan]
  );

  const handleToggleSourceScope = (sourceId: string) => {
    if (!workspace) return;
    setSelectedSourceIds((prev) => {
      if (prev.length === 0) {
        return workspace.sources.map((s) => s.sourceId).filter((id) => id !== sourceId);
      }
      if (prev.includes(sourceId)) {
        const next = prev.filter((id) => id !== sourceId);
        return next.length === 0 ? [] : next;
      }
      const next = [...prev, sourceId];
      return next.length === workspace.sources.length ? [] : next;
    });
  };

  const executeQuery = useCallback(
    async (overrideText?: string, overrideMode?: AnswerMode, fromLiveVoice = false) => {
      const promptText = (overrideText ?? queryInput).trim();
      const effectiveMode = overrideMode ?? answerMode;
      if (!promptText || !currentProject) return;
      setSearching(true);
      if (!fromLiveVoice) {
        setLiveVoiceOutput('');
      }
      try {
        const channel: 'voice' | 'text' =
          fromLiveVoice || liveAudio.micActive ? 'voice' : 'text';
        const userTurn = await api.recordTurn({
          conversationId: CONVERSATION_ID,
          role: 'user',
          text: promptText,
          inputChannel: channel,
        });
        const res = await api.searchKnowledge({
          query: promptText,
          projectId: currentProject.projectId,
          sourceIds: selectedSourceIds.length > 0 ? selectedSourceIds : undefined,
          answerMode: effectiveMode,
          conversationId: CONVERSATION_ID,
        });
        const assistantTurn = await api.recordTurn({
          conversationId: CONVERSATION_ID,
          role: 'assistant',
          text: res.answer,
          inputChannel: 'text',
          evidenceSetId: res.evidenceSet.evidenceSetId,
        });

        setTurns((prev) => [
          ...prev,
          {
            turnId: userTurn.turnId,
            revision: userTurn.revision,
            role: 'user',
            text: userTurn.text,
            channel,
          },
          {
            turnId: assistantTurn.turnId,
            revision: assistantTurn.revision,
            role: 'assistant',
            text: res.answer,
            channel: 'text',
            evidenceSetId: res.evidenceSet.evidenceSetId,
          },
        ]);
        setActiveEvidence(res.evidenceSet);
        await refreshWorkspace();
        if (res.knowledgeGap) {
          notify('Evidence not found: abstained and logged to Knowledge-Gap Queue.');
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Query failed.');
      } finally {
        setSearching(false);
      }
    },
    [queryInput, answerMode, currentProject, liveAudio.micActive, selectedSourceIds, refreshWorkspace, notify]
  );

  executeQueryRef.current = executeQuery;

  const handleRunQuery = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    await executeQuery();
  };

  const correctTurnDirect = useCallback(
    async (turnId: string, correctedText: string) => {
      if (!correctedText.trim() || !currentProject) return;
      setSearching(true);
      try {
        const res = await api.correctTurn(turnId, {
          conversationId: CONVERSATION_ID,
          correctedText: correctedText.trim(),
          projectId: currentProject.projectId,
          answerMode,
        });
        setTurns((prev) => [
          ...prev,
          {
            turnId: res.newTurnRevision.turnId,
            revision: res.newTurnRevision.revision,
            role: 'user',
            text: res.newTurnRevision.text,
            channel: 'transcript_correction',
          },
          {
            turnId: `${turnId}_ans_r${res.newTurnRevision.revision}`,
            revision: res.newTurnRevision.revision,
            role: 'assistant',
            text: res.answer,
            channel: 'text',
            evidenceSetId: res.evidenceSet.evidenceSetId,
          },
        ]);
        setLiveHeardText(res.newTurnRevision.text);
        setActiveEvidence(res.evidenceSet);
        setEditingTurnId(null);
        await refreshWorkspace();
        notify(
          res.invalidatedPlanIds.length > 0
            ? `Transcript corrected (rev ${res.newTurnRevision.revision}): re-ran retrieval & marked ${res.invalidatedPlanIds.length} open plan(s) STALE (R03).`
            : `Transcript corrected (rev ${res.newTurnRevision.revision}) and retrieval re-run.`
        );
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Transcript correction failed.');
      } finally {
        setSearching(false);
      }
    },
    [currentProject, answerMode, refreshWorkspace, notify]
  );

  const handleSaveTranscriptCorrection = async (turnId: string) => {
    await correctTurnDirect(turnId, editTurnText);
  };

  const handleResetDemo = async () => {
    try {
      const res = await api.resetWorkspace();
      setWorkspace(res.snapshot);
      setTurns([]);
      setLiveHeardText('');
      setLiveVoiceOutput('');
      setActiveEvidence(null);
      setSelectedPlanId(null);
      setSelectedSourceIds([]);
      notify('Reset mock workspace and seeded fixtures.');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Reset failed.');
    }
  };

  if (loading || !workspace) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-600">
        Initializing EchoMind control plane...
      </div>
    );
  }

  const pendingApprovalsCount = workspace.approvalRequests.filter((a) => a.status === 'pending').length;
  const latestAssistantTurn = [...turns].reverse().find((t) => t.role === 'assistant') ?? null;
  const latestUserTurn = [...turns].reverse().find((t) => t.role === 'user') ?? null;

  // Default compact floating meeting-copilot mode (does not block full screen until Expand is clicked)
  if (!workbenchExpanded) {
    return (
      <div className="min-h-screen bg-slate-100/60 text-slate-900 relative">
        <FloatingCopilotDock
          liveState={liveAudio.state}
          micActive={liveAudio.micActive}
          muted={liveAudio.muted}
          liveNotice={liveAudio.notice}
          liveHeardText={liveHeardText}
          liveVoiceOutput={liveVoiceOutput}
          answerMode={answerMode}
          searching={searching}
          activeEvidence={activeEvidence}
          latestAnswer={latestAssistantTurn?.text ?? null}
          latestUserTurnId={latestUserTurn?.turnId ?? null}
          latestUserQuery={latestUserTurn?.text ?? null}
          pendingApprovalsCount={pendingApprovalsCount}
          googleEmail={googleUser?.email ?? null}
          googleAuthBusy={googleAuthBusy}
          queryInput={queryInput}
          onQueryInputChange={setQueryInput}
          onChangeAnswerMode={setAnswerMode}
          onConnectLive={() => void liveAudio.connect(true)}
          onDisconnectLive={liveAudio.disconnect}
          onToggleMute={() => liveAudio.setMuted(!liveAudio.muted)}
          onSendBargeIn={liveAudio.sendBargeIn}
          onRunQuery={(txt, mode) => executeQuery(txt, mode, false)}
          onCorrectLatestTurn={correctTurnDirect}
          onGoogleSignIn={() => void handleGoogleSignIn()}
          onExpandFull={(tab) => {
            if (tab) setActiveTab(tab);
            setWorkbenchExpanded(true);
          }}
          onCardSaved={() => void refreshWorkspace()}
          onNotify={notify}
        />

        {toast && (
          <div
            role="status"
            className="fixed bottom-4 right-4 z-50 max-w-md rounded-lg border border-indigo-200 bg-white/95 px-4 py-2.5 text-xs font-medium text-indigo-950 shadow-lg backdrop-blur-md flex items-center justify-between gap-3"
          >
            <span>{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-xs font-semibold text-indigo-700 hover:underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <OfflineIndicator />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Left Workspace Sidebar */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-white flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <span className="font-display text-base font-bold tracking-tight text-slate-900">
            EchoMind
          </span>
          <span className="font-mono text-[11px] text-slate-500">v0.3</span>
        </div>

        {/* Unified Google Account & Local Demo Identity */}
        <div className="px-4 py-3.5 border-b border-slate-200 bg-slate-50/70 space-y-2.5">
          {googleUser ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
                  <Cloud className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Google Cloud Sync
                </span>
                <button
                  type="button"
                  disabled={googleAuthBusy}
                  onClick={() => void handleGoogleSignOut()}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
                >
                  <LogOut className="h-3 w-3" aria-hidden="true" />
                  Sign out
                </button>
              </div>
              <div className="text-xs font-medium text-slate-900 truncate">
                {googleUser.displayName || 'Google User'}
              </div>
              <div className="text-[11px] font-mono text-slate-500 truncate">
                {googleUser.email}
              </div>
              <div>
                <label
                  htmlFor="google-demo-role"
                  className="block text-[11px] font-medium text-slate-600 mb-1"
                >
                  Demo Role (Single Google Account)
                </label>
                <select
                  id="google-demo-role"
                  disabled={googleAuthBusy}
                  value={demoPersona}
                  onChange={(e) => void handleSwitchDemoPersona(e.target.value as DemoPersona)}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                >
                  <option value="requester">Requester (Triage &amp; Plan)</option>
                  <option value="approver">Approver (2nd User Sign-Off)</option>
                  <option value="admin">Admin (Governance &amp; Kill-Switch)</option>
                </select>
              </div>
              {cloudSummary && (
                <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                  Synced: {cloudSummary.actionPlansCount} plans · {cloudSummary.savedCardsCount} cards
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={googleAuthBusy}
                onClick={() => void handleGoogleSignIn()}
                className="flex w-full items-center justify-center gap-2 rounded-md bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <LogIn className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {googleAuthBusy ? 'Signing in...' : 'Sign in with Google'}
              </button>
              <p className="text-[11px] text-slate-500 leading-snug">
                One Google account for sign-in, Firestore cloud sync &amp; Gemini demo.
              </p>
              {fixtureUsers.length > 0 && (
                <div className="pt-2 border-t border-slate-200 space-y-1.5">
                  <label
                    htmlFor="dev-identity-select"
                    className="block text-[11px] font-semibold text-slate-700"
                  >
                    Local Demo Identity
                  </label>
                  <select
                    id="dev-identity-select"
                    value={workspace.actor.userId}
                    onChange={(e) => void loginAsFixtureUser(e.target.value)}
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    {fixtureUsers.map((u) => (
                      <option key={u.userId} value={u.userId}>
                        {u.displayName} · {u.roles[0]}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] font-mono text-slate-500">
                    {workspace.actor.tenantId} · {workspace.actor.roles.join(', ')}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Project / Repository Scope Selector */}
        <div className="px-4 py-3 border-b border-slate-200 space-y-1.5">
          <label htmlFor="project-scope" className="block text-[11px] font-semibold text-slate-700">
            Project Scope
          </label>
          <select
            id="project-scope"
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
          >
            {workspace.projects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.name}
              </option>
            ))}
          </select>
          {currentProject && (
            <p className="text-[11px] font-mono text-slate-500">
              {currentProject.repositoryFullName}
            </p>
          )}
        </div>

        {/* Primary Navigation */}
        <nav aria-label="Workspace navigation" className="p-3 space-y-1 flex-1">
          {(
            [
              { id: 'triage', label: 'Triage Workbench', icon: MessageSquare },
              {
                id: 'approvals',
                label:
                  pendingApprovalsCount > 0
                    ? `Approvals (${pendingApprovalsCount})`
                    : 'Approvals',
                icon: CheckSquare,
              },
              { id: 'knowledge', label: 'Knowledge & Memory', icon: BookOpen },
              { id: 'feedback', label: 'Feedback & Metrics', icon: Sliders },
              { id: 'admin', label: 'Admin & MCP', icon: Settings },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-4 text-[11px] text-slate-500 space-y-1">
          <p className="font-mono">
            Connector: {workspace.manifest.connectorMode.toUpperCase()}
            {workspace.manifest.isMockConnector ? ' (Offline Mock)' : ''}
          </p>
          <p>No automatic deployments or model auto-training.</p>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean 3-Zone Top Header */}
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 bg-white px-6 py-3.5">
          <div className="text-xs text-slate-500 truncate">
            <span className="font-medium text-slate-900">{currentProject?.name || 'Workspace'}</span>
            <span aria-hidden="true"> / </span>
            <span className="capitalize">{activeTab}</span>
            <span aria-hidden="true"> · </span>
            <span className="font-mono">{workspace.actor.displayName}</span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setWorkbenchExpanded(false)}
              className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              Float Bar
            </button>
            <button
              type="button"
              onClick={() => void handleResetDemo()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset Fixtures
            </button>
          </div>
        </header>

        {toast && (
          <div
            role="status"
            className="border-b border-indigo-200 bg-indigo-50 px-6 py-2.5 text-xs font-medium text-indigo-950 flex items-center justify-between gap-4"
          >
            <span>{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-xs font-semibold text-indigo-700 hover:underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Active View Content */}
        {activeTab === 'triage' && currentProject ? (
          <div className="flex-1 grid lg:grid-cols-12 min-h-0">
            <main className="lg:col-span-8 p-6 space-y-6 overflow-y-auto">
              {/* Live Audio & Typed Fallback Bar (V01-V04, T16) */}
              <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
                  <div>
                    <h1 className="text-base font-semibold text-slate-900">
                      Release-Blocker Triage Copilot
                    </h1>
                    <p className="mt-0.5 text-xs text-slate-500">{liveAudio.notice}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {liveAudio.state === 'disconnected' || liveAudio.state === 'text_fallback' ? (
                      <button
                        type="button"
                        onClick={() => void liveAudio.connect(true)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
                      >
                        <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                        Connect Live Audio
                      </button>
                    ) : (
                      <>
                        <span className="inline-flex items-center gap-1.5 text-xs font-mono text-emerald-700">
                          <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                          {liveAudio.state === 'connected_live' ? 'Live Audio' : 'Mock Live Bridge'}
                        </span>
                        <button
                          type="button"
                          onClick={() => liveAudio.setMuted(!liveAudio.muted)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          {liveAudio.muted ? (
                            <>
                              <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
                              Unmute
                            </>
                          ) : (
                            <>
                              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                              Mute
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => liveAudio.sendBargeIn()}
                          className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                        >
                          <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                          Interrupt
                        </button>
                        <button
                          type="button"
                          onClick={() => liveAudio.disconnect()}
                          className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Disconnect
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Answer Mode Segmented Selector (Enhancement #3) */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div
                    role="group"
                    aria-label="Answer mode selector"
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1"
                  >
                    {(['quick', 'explain', 'compare', 'evidence-only'] as AnswerMode[]).map(
                      (mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setAnswerMode(mode)}
                          className={`rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 ${
                            answerMode === mode
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {mode}
                        </button>
                      )
                    )}
                  </div>
                  {liveAudio.resumptionHandle && (
                    <span className="font-mono text-[11px] text-slate-500">
                      Resumption: {liveAudio.resumptionHandle}
                    </span>
                  )}
                </div>

                {/* Query Form (Typed Text Fallback + Primary Entry) */}
                <form onSubmit={(e) => void handleRunQuery(e)} className="flex gap-2">
                  <input
                    type="text"
                    aria-label="Release triage prompt"
                    value={queryInput}
                    onChange={(e) => setQueryInput(e.target.value)}
                    placeholder="Ask over release criteria, incident notes, or blocker policy..."
                    className="flex-1 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={searching}
                    className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    {searching ? 'Retrieving...' : 'Retrieve Evidence'}
                  </button>
                </form>

                {/* Conversation Transcript with Inline Transcript Correction (R03) */}
                {turns.length > 0 && (
                  <div className="space-y-3 border-t border-slate-200 pt-4 max-h-72 overflow-y-auto">
                    {turns.map((t, idx) => (
                      <div
                        key={`${t.turnId}_${t.revision}_${idx}`}
                        className={`rounded-md border p-3 text-xs ${
                          t.role === 'user'
                            ? 'border-slate-200 bg-slate-50'
                            : 'border-indigo-100 bg-indigo-50/30'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span className="font-semibold text-slate-800">
                            {t.role === 'user' ? workspace.actor.displayName : 'EchoMind'} · rev{' '}
                            {t.revision} · {t.channel}
                          </span>
                          {t.role === 'user' && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTurnId(t.turnId);
                                setEditTurnText(t.text);
                              }}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:underline"
                            >
                              <Edit2 className="h-3 w-3" aria-hidden="true" />
                              Correct Transcript
                            </button>
                          )}
                        </div>
                        {editingTurnId === t.turnId ? (
                          <div className="mt-2 flex gap-2">
                            <input
                              type="text"
                              aria-label="Edit transcript correction"
                              value={editTurnText}
                              onChange={(e) => setEditTurnText(e.target.value)}
                              className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => void handleSaveTranscriptCorrection(t.turnId)}
                              className="rounded bg-slate-900 px-3 py-1 text-xs font-medium text-white"
                            >
                              Rerun Retrieval
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingTurnId(null)}
                              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <p className="mt-1.5 whitespace-pre-line text-slate-800 leading-relaxed">
                            {t.text}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Decision Card, Target Resolution, Diff, Read-Back, Confirm & Receipts */}
              <ActionWorkflowPanel
                project={currentProject}
                decision={currentDecision}
                evidenceSet={activeEvidence}
                conversationId={CONVERSATION_ID}
                activePlan={activePlan}
                activeReadback={activeReadback}
                reconciliationJobs={workspace.reconciliationJobs}
                onPlanUpdated={(p: ActionPlan) => setSelectedPlanId(p.planId)}
                onRefreshWorkspace={refreshWorkspace}
                onSpeakReadback={liveAudio.speakReadback}
                onSendBargeIn={liveAudio.sendBargeIn}
                onNotify={notify}
              />
            </main>

            <div className="lg:col-span-4 min-h-0">
              <EvidenceDrawer
                evidenceSet={activeEvidence}
                sources={workspace.sources}
                selectedSourceIds={selectedSourceIds}
                onToggleSourceScope={handleToggleSourceScope}
                onCardSaved={() => void refreshWorkspace()}
                onNotify={notify}
              />
            </div>
          </div>
        ) : (
          <main className="flex-1 p-6 max-w-6xl w-full mx-auto">
            {activeTab === 'approvals' && (
              <ApprovalsView
                actor={workspace.actor}
                approvals={workspace.approvalRequests}
                onRefreshWorkspace={refreshWorkspace}
                onSwitchUser={loginAsFixtureUser}
                onNotify={notify}
              />
            )}
            {activeTab === 'knowledge' && currentProject && (
              <KnowledgeView
                project={currentProject}
                sources={workspace.sources}
                savedCards={workspace.savedCards}
                knowledgeGaps={workspace.knowledgeGaps}
                memoryProposals={workspace.memoryProposals}
                onRefreshWorkspace={refreshWorkspace}
                onNotify={notify}
              />
            )}
            {activeTab === 'feedback' && (
              <FeedbackView
                feedbackEvents={workspace.feedbackEvents}
                actionPlans={workspace.actionPlans}
                metrics={workspace.metrics}
                onRefreshWorkspace={refreshWorkspace}
                onNotify={notify}
              />
            )}
            {activeTab === 'admin' && (
              <AdminView
                actor={workspace.actor}
                connectors={workspace.connectors}
                manifest={workspace.manifest}
                actionPlans={workspace.actionPlans}
                auditLog={workspace.auditLog}
                onRefreshWorkspace={refreshWorkspace}
                onNotify={notify}
              />
            )}
          </main>
        )}
      </div>

      <OfflineIndicator />
    </div>
  );
}
