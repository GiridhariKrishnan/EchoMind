import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  ActionPlan,
  FeedbackEvent,
  KnowledgeGap,
  SavedEvidenceCard,
} from '../core/types';

export type DemoPersona = 'requester' | 'approver' | 'admin';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

// Blueprint volumetric helpers matching firebase-blueprint.json & firestore.rules verbatim
const sanitizeId = (raw: string, maxLen: number): string => {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : 'id_default';
};

const clampStr = (raw: string, maxLen: number, fallback = '-'): string => {
  const trimmed = (raw || '').trim();
  if (!trimmed) return fallback;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
};

export async function signInWithGoogle(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function signOutGoogle(): Promise<void> {
  await signOut(auth);
}

/**
 * Ensures the user's Master Gate root doc (/users/{uid}) and PII-isolated
 * private profile (/users/{uid}/private/profile) exist and stay synced.
 */
export async function ensureUserWorkspace(
  user: User,
  demoPersona: DemoPersona,
  activeProjectId: string
): Promise<void> {
  const uid = sanitizeId(user.uid, 128);
  const rootPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/profile`;
  const displayName = clampStr(user.displayName || user.email?.split('@')[0] || 'EchoMind User', 120);
  const projectId = sanitizeId(activeProjectId || 'proj_acme_auth', 64);

  try {
    const rootRef = doc(db, 'users', uid);
    const rootSnap = await getDoc(rootRef);
    if (!rootSnap.exists()) {
      await setDoc(rootRef, {
        uid,
        displayName,
        demoPersona,
        activeProjectId: projectId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(rootRef, {
        displayName,
        demoPersona,
        activeProjectId: projectId,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, rootPath);
  }

  if (user.email) {
    try {
      const privRef = doc(db, 'users', uid, 'private', 'profile');
      const privSnap = await getDoc(privRef);
      const email = clampStr(user.email, 254, 'user@example.com');
      if (!privSnap.exists()) {
        await setDoc(privRef, {
          ownerId: uid,
          email,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(privRef, {
          email,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, privatePath);
    }
  }
}

export async function syncSavedCardToCloud(uidRaw: string, card: SavedEvidenceCard): Promise<void> {
  const uid = sanitizeId(uidRaw, 128);
  const cardId = sanitizeId(card.cardId, 64);
  const path = `users/${uid}/savedCards/${cardId}`;
  try {
    const ref = doc(db, 'users', uid, 'savedCards', cardId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        cardId,
        sourceId: sanitizeId(card.citation.sourceId, 128),
        sourceVersionId: sanitizeId(card.citation.sourceVersionId, 128),
        title: clampStr(card.title, 200),
        snippet: clampStr(card.citation.snippet, 1200),
        sourceDeleted: Boolean(card.flaggedSourceDeleted),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        sourceDeleted: Boolean(card.flaggedSourceDeleted),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncActionPlanToCloud(
  uidRaw: string,
  plan: ActionPlan,
  approvalStatus: 'not_requested' | 'pending' | 'approved' | 'rejected'
): Promise<void> {
  const uid = sanitizeId(uidRaw, 128);
  const planId = sanitizeId(plan.planId, 64);
  const path = `users/${uid}/actionPlans/${planId}`;
  const ghOp = plan.operations.find((o) => o.kind === 'github_create_issue');
  const issueTitle = clampStr(String(ghOp?.args.title || 'Release blocker remediation'), 240);
  const issueUrl = clampStr(ghOp?.receipt?.externalUrl || '', 300, '');
  const labels = (plan.resolvedTargets.labels || [])
    .slice(0, 10)
    .map((l) => clampStr(String(l), 50));

  try {
    const ref = doc(db, 'users', uid, 'actionPlans', planId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        planId,
        projectId: sanitizeId(plan.projectId, 64),
        revision: Math.max(1, Math.min(1000, plan.revision)),
        payloadDigest: plan.payloadDigest,
        state: plan.state,
        issueTitle,
        repositoryFullName: clampStr(plan.resolvedTargets.repositoryFullName, 120),
        assigneeLogin: clampStr(plan.resolvedTargets.assigneeLogin, 80),
        approverDisplayName: clampStr(plan.resolvedTargets.approverDisplayName, 120),
        labels,
        issueUrl,
        approvalStatus,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (snap.data()?.state !== 'CANCELED') {
      await updateDoc(ref, {
        revision: Math.max(1, Math.min(1000, plan.revision)),
        payloadDigest: plan.payloadDigest,
        state: plan.state,
        issueTitle,
        labels,
        issueUrl,
        approvalStatus,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncKnowledgeGapToCloud(uidRaw: string, gap: KnowledgeGap): Promise<void> {
  const uid = sanitizeId(uidRaw, 128);
  const gapId = sanitizeId(gap.gapId, 64);
  const path = `users/${uid}/knowledgeGaps/${gapId}`;
  try {
    const ref = doc(db, 'users', uid, 'knowledgeGaps', gapId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        gapId,
        query: clampStr(gap.query, 500),
        status: gap.status === 'resolved' ? 'resolved' : 'open',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (snap.data()?.status !== 'resolved' && gap.status === 'resolved') {
      await updateDoc(ref, {
        status: 'resolved',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

function mapFeedbackTriageStatus(
  status: FeedbackEvent['triageStatus']
): 'submitted' | 'triaged' | 'converted_to_eval' | 'fix_queued' | 'verified' | 'closed' {
  switch (status) {
    case 'NEW':
      return 'submitted';
    case 'CLASSIFIED':
    case 'NEEDS_REVIEW':
    case 'ACCEPTED':
      return 'triaged';
    case 'EVALUATED':
      return 'converted_to_eval';
    case 'FIX_PROPOSED':
    case 'RELEASED':
      return 'fix_queued';
    case 'VERIFIED':
      return 'verified';
    case 'REJECTED':
    case 'DUPLICATE':
      return 'closed';
  }
}

export async function syncFeedbackToCloud(uidRaw: string, fb: FeedbackEvent): Promise<void> {
  const uid = sanitizeId(uidRaw, 128);
  const feedbackId = sanitizeId(fb.feedbackEventId, 64);
  const mappedStatus = mapFeedbackTriageStatus(fb.triageStatus);
  const path = `users/${uid}/feedbackEvents/${feedbackId}`;
  try {
    const ref = doc(db, 'users', uid, 'feedbackEvents', feedbackId);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        feedbackId,
        stage: fb.stage,
        category: clampStr(fb.category, 64),
        severity: fb.severity,
        triageStatus: mappedStatus,
        userComment: clampStr(fb.userComment, 1000),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (snap.data()?.triageStatus !== 'closed') {
      await updateDoc(ref, {
        triageStatus: mappedStatus,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export interface CloudSyncSummary {
  savedCardsCount: number;
  actionPlansCount: number;
  knowledgeGapsCount: number;
  feedbackCount: number;
}

export async function loadCloudSyncSummary(uidRaw: string): Promise<CloudSyncSummary> {
  const uid = sanitizeId(uidRaw, 128);
  const countSub = async (sub: string): Promise<number> => {
    const path = `users/${uid}/${sub}`;
    try {
      const q = query(collection(db, 'users', uid, sub), where('ownerId', '==', uid), limit(50));
      const snap = await getDocs(q);
      return snap.size;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  };

  const [savedCardsCount, actionPlansCount, knowledgeGapsCount, feedbackCount] = await Promise.all([
    countSub('savedCards'),
    countSub('actionPlans'),
    countSub('knowledgeGaps'),
    countSub('feedbackEvents'),
  ]);

  return { savedCardsCount, actionPlansCount, knowledgeGapsCount, feedbackCount };
}
