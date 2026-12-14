import type { User } from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  writeBatch,
  runTransaction,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  increment,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { computeSafeCreditAdjustment } from '../utils/fileValidation';
import {
  BLUEPRINT_LIMITS,
  type DataProject,
  type ParsedFileResponse,
  type PlanTier,
  type ProjectFileStatus,
  type ProjectMode,
  type ProjectStatus,
  type ReferralCodeIndex,
  type SupportFlowchart,
  type SupportLanguage,
  type SupportSeverity,
  type SupportStep,
  type SupportSuggestedAction,
  type SupportTicket,
  type SupportTicketStatus,
  type UserProfile,
  type UserRole,
} from '../types';

function generateSafeId(prefix: string): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${randomPart}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

export function createClientProjectId(): string {
  return generateSafeId('proj');
}

function generateReferralCode(uid: string): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let seed = 0;
  for (let i = 0; i < uid.length; i++) {
    seed = (seed * 31 + uid.charCodeAt(i)) >>> 0;
  }
  const timeEntropy = Date.now() >>> 0;
  let code = 'DC';
  for (let i = 0; i < 6; i++) {
    const rand = Math.floor(Math.random() * alphabet.length);
    const idx = (seed + timeEntropy + rand + i * 7) % alphabet.length;
    code += alphabet[idx];
  }
  return code;
}

const UTF8_ENCODER = new TextEncoder();

function truncateUtf8(val: string, maxBytes: number): string {
  const str = String(val ?? '');
  if (UTF8_ENCODER.encode(str).length <= maxBytes) {
    return str;
  }
  let low = 0;
  let high = str.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (UTF8_ENCODER.encode(str.slice(0, mid)).length <= maxBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return str.slice(0, low);
}

function truncate(val: string, maxBytes: number): string {
  return truncateUtf8(String(val ?? '').trim(), maxBytes);
}

function sanitizeColumns(columns: string[]): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (const rawCol of columns) {
    if (out.length >= BLUEPRINT_LIMITS.MAX_COLUMNS) break;
    const base = truncate(String(rawCol || ''), BLUEPRINT_LIMITS.MAX_COLUMN_NAME_LEN - 6);
    if (!base) continue;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    const uniqueName = count === 0 ? base : `${base} (${count + 1})`;
    out.push(truncateUtf8(uniqueName, BLUEPRINT_LIMITS.MAX_COLUMN_NAME_LEN));
  }
  return out;
}

function sanitizeCleanedRows(
  rows: Record<string, string>[],
  columns: string[]
): Record<string, string>[] {
  const MAX_ROWS_BUDGET_BYTES = 680 * 1024; // Keep well under Firestore's 1 MiB document hard limit
  let usedBytes = 0;
  const result: Record<string, string>[] = [];

  for (const row of rows.slice(0, BLUEPRINT_LIMITS.MAX_CLEANED_ROWS)) {
    const cleanRow: Record<string, string> = {};
    let rowBytes = 16;
    for (const col of columns) {
      const rawVal = row[col];
      const val = rawVal !== undefined && rawVal !== null ? truncateUtf8(String(rawVal), 800) : '';
      cleanRow[col] = val;
      rowBytes += UTF8_ENCODER.encode(col).length + UTF8_ENCODER.encode(val).length + 8;
    }
    if (usedBytes + rowBytes > MAX_ROWS_BUDGET_BYTES && result.length > 0) {
      break;
    }
    usedBytes += rowBytes;
    result.push(cleanRow);
  }
  return result;
}

export function isBootstrappedAdminEmail(email?: string | null): boolean {
  return (email || '').toLowerCase() === BLUEPRINT_LIMITS.BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
}

export async function checkIsAdminUser(uid: string, email?: string | null): Promise<boolean> {
  if (isBootstrappedAdminEmail(email)) return true;
  const path = `admins/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists();
  } catch (error) {
    // Non-admin users can read their own admins/{uid} doc per rules; handle unexpected errors cleanly
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Ensures the authenticated Firebase user has a Cloud Firestore profile.
 * Brand-new users atomically receive 2 free project credits and a unique referral code index.
 */
export async function ensureUserProfile(
  firebaseUser: User,
  fallbackDisplayName?: string
): Promise<{
  profile: UserProfile;
  isNewUser: boolean;
}> {
  const userPath = `users/${firebaseUser.uid}`;
  const userRef = doc(db, 'users', firebaseUser.uid);

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (existingSnap.exists()) {
    return {
      profile: existingSnap.data() as UserProfile,
      isNewUser: false,
    };
  }

  const email = truncate(firebaseUser.email || '', 254);
  if (!email) {
    throw new Error('Your account does not have a verified email address.');
  }

  const displayName =
    truncate(
      firebaseUser.displayName ||
        fallbackDisplayName?.trim() ||
        email.split('@')[0] ||
        'Data clean User',
      BLUEPRINT_LIMITS.DISPLAY_NAME_MAX
    ) || 'Data clean User';
  const photoURL = truncate(firebaseUser.photoURL || '', BLUEPRINT_LIMITS.PHOTO_URL_MAX);
  const role: UserRole = isBootstrappedAdminEmail(email) ? 'admin' : 'user';

  // Generate a collision-free referral code
  let referralCode = generateReferralCode(firebaseUser.uid);
  for (let attempt = 0; attempt < 3; attempt++) {
    const codeCheckRef = doc(db, 'referralCodes', referralCode);
    try {
      const codeSnap = await getDoc(codeCheckRef);
      if (!codeSnap.exists()) break;
      referralCode = generateReferralCode(`${firebaseUser.uid}_${attempt}_${Date.now()}`);
    } catch {
      break;
    }
  }

  const firstName = truncate(displayName.split(/\s+/)[0] || 'Member', 60) || 'Member';
  const codeRef = doc(db, 'referralCodes', referralCode);

  const batch = writeBatch(db);
  batch.set(codeRef, {
    code: referralCode,
    referrerUid: firebaseUser.uid,
    referrerName: firstName,
    createdAt: serverTimestamp(),
  });
  batch.set(userRef, {
    uid: firebaseUser.uid,
    email,
    displayName,
    photoURL,
    role,
    plan: 'free' as PlanTier,
    credits: BLUEPRINT_LIMITS.INITIAL_FREE_CREDITS,
    totalProjectsCreated: 0,
    referralCode,
    referredBy: '',
    referralCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, userPath);
  }

  try {
    const freshSnap = await getDoc(userRef);
    return {
      profile: freshSnap.data() as UserProfile,
      isNewUser: true,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }
}

/**
 * Verifies a referral code securely and atomically awards +2 credits to the referrer.
 * Backend Firestore security rules strictly enforce:
 *  - No self-referrals (referrerUid != callerUid)
 *  - No duplicate referrals (referrals/{refereeUid} unique document ID + referredBy == "")
 *  - Valid code ownership (referralCodes/{code}.referrerUid == referrerUid)
 */
export async function redeemReferralCode(
  currentUser: UserProfile,
  rawCodeInput: string
): Promise<{ referrerName: string; referrerUid: string; code: string }> {
  const code = rawCodeInput.trim().toUpperCase();

  if (!BLUEPRINT_LIMITS.REFERRAL_CODE_REGEX.test(code)) {
    throw new Error('Referral code must be 6 to 12 uppercase letters and numbers.');
  }

  if (code === currentUser.referralCode) {
    throw new Error('Self-referrals are not permitted. Share your code with a colleague instead.');
  }

  if (currentUser.referredBy) {
    throw new Error('You have already redeemed a referral code on this account.');
  }

  // Step 1: Verify referral code exists via non-PII lookup index
  const codePath = `referralCodes/${code}`;
  let codeSnap;
  try {
    codeSnap = await getDoc(doc(db, 'referralCodes', code));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, codePath);
  }

  if (!codeSnap.exists()) {
    throw new Error('Invalid referral code. Please double-check the code and try again.');
  }

  const codeData = codeSnap.data() as ReferralCodeIndex;
  if (codeData.referrerUid === currentUser.uid) {
    throw new Error('Self-referrals are blocked on both client and server.');
  }

  // Step 2: Check idempotent referral ledger to prevent duplicates cleanly before batch
  const referralPath = `referrals/${currentUser.uid}`;
  try {
    const existingRef = await getDoc(doc(db, 'referrals', currentUser.uid));
    if (existingRef.exists()) {
      throw new Error('A verified referral has already been recorded for your account.');
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('already been recorded')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.GET, referralPath);
  }

  // Step 3: Execute atomic 4-write batch validated by Firestore Security Rules
  const logId = generateSafeId('log');
  const batch = writeBatch(db);

  batch.set(doc(db, 'referrals', currentUser.uid), {
    refereeUid: currentUser.uid,
    refereeEmail: currentUser.email,
    referrerUid: codeData.referrerUid,
    referralCode: code,
    creditsAwarded: BLUEPRINT_LIMITS.REFERRAL_REWARD_CREDITS,
    status: 'verified',
    createdAt: serverTimestamp(),
  });

  batch.update(doc(db, 'users', codeData.referrerUid), {
    credits: increment(BLUEPRINT_LIMITS.REFERRAL_REWARD_CREDITS),
    referralCount: increment(1),
    updatedAt: serverTimestamp(),
  });

  batch.update(doc(db, 'users', currentUser.uid), {
    referredBy: codeData.referrerUid,
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: currentUser.uid,
    targetUid: codeData.referrerUid,
    action: 'referral_verified',
    details: truncate(
      `Verified referral ${code} redeemed by ${currentUser.email} (+1 bonus file unlocked once friend uses 2 files)`,
      BLUEPRINT_LIMITS.AUDIT_DETAILS_MAX
    ),
    creditDelta: BLUEPRINT_LIMITS.REFERRAL_REWARD_CREDITS,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
    return { referrerName: codeData.referrerName, referrerUid: codeData.referrerUid, code };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, referralPath);
  }
}

/**
 * Atomically creates a new project and deducts 1 credit from live server users/{uid}
 * inside a Firestore transaction.
 * - Uses idempotencyProjectId so network retries / double submits NEVER deduct twice.
 * - Reads live server credits inside the transaction (never stale React state).
 * - Strictly enforced by Firestore security rules if users/{uid}.credits < 1.
 */
export async function createProjectWithCreditDeduction(
  user: UserProfile,
  input: {
    idempotencyProjectId?: string;
    name: string;
    description: string;
    mode: ProjectMode;
    rawDataPreview?: string;
    columns?: string[];
    cleanedRows?: Record<string, string>[];
    rawRowCount?: number;
    cleanedRowCount?: number;
    issuesFixedCount?: number;
    cleaningSummary?: string;
  }
): Promise<string> {
  const cleanName = truncate(input.name, BLUEPRINT_LIMITS.PROJECT_NAME_MAX);
  if (!cleanName) {
    throw new Error('Project name is required.');
  }

  const cleanDesc = truncate(input.description || '', BLUEPRINT_LIMITS.PROJECT_DESC_MAX);
  const cleanPreview = truncateUtf8(input.rawDataPreview || '', BLUEPRINT_LIMITS.RAW_DATA_PREVIEW_MAX);
  const safeCols = input.columns && input.columns.length > 0 ? sanitizeColumns(input.columns) : [];
  const safeRows =
    safeCols.length > 0 && input.cleanedRows && input.cleanedRows.length > 0
      ? sanitizeCleanedRows(input.cleanedRows, safeCols)
      : [];
  const safeRawRowCount = Math.max(
    0,
    Math.min(100000, Math.round(input.rawRowCount ?? safeRows.length))
  );
  const safeCleanedRowCount = Math.max(
    0,
    Math.min(100000, Math.round(input.cleanedRowCount ?? safeRows.length))
  );
  const safeIssuesFixedCount = Math.max(
    0,
    Math.min(100000, Math.round(input.issuesFixedCount ?? 0))
  );
  const safeSummary = truncate(input.cleaningSummary || '', BLUEPRINT_LIMITS.CLEANING_SUMMARY_MAX);

  const requestedId = (input.idempotencyProjectId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  const projectId = requestedId || generateSafeId('proj');
  const logId = `log_${projectId}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);

  const projectRef = doc(db, 'projects', projectId);
  const userRef = doc(db, 'users', user.uid);
  const logRef = doc(db, 'auditLogs', logId);

  try {
    await runTransaction(db, async (tx) => {
      const existingProj = await tx.get(projectRef);
      if (existingProj.exists()) {
        // Idempotent retry: project already created & credit already deducted once
        return;
      }

      const liveUserSnap = await tx.get(userRef);
      if (!liveUserSnap.exists()) {
        throw new Error('User account record was not found. Please sign in again.');
      }

      const liveUser = liveUserSnap.data() as UserProfile;
      const liveCredits = typeof liveUser.credits === 'number' ? liveUser.credits : 0;
      const liveTotalCreated =
        typeof liveUser.totalProjectsCreated === 'number' ? liveUser.totalProjectsCreated : 0;

      if (liveCredits < 1) {
        throw new Error(
          'You have 0 project credits remaining. Refer a colleague or upgrade your plan to create new projects.'
        );
      }

      tx.set(projectRef, {
        id: projectId,
        ownerId: user.uid,
        name: cleanName,
        description: cleanDesc,
        mode: input.mode,
        status: 'active' as ProjectStatus,
        columns: safeCols,
        rawRowCount: safeRawRowCount,
        cleanedRowCount: safeCleanedRowCount,
        issuesFixedCount: safeIssuesFixedCount,
        rawDataPreview: cleanPreview,
        cleanedRows: safeRows,
        cleaningSummary: safeSummary,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.update(userRef, {
        credits: liveCredits - 1,
        totalProjectsCreated: liveTotalCreated + 1,
        updatedAt: serverTimestamp(),
      });

      tx.set(logRef, {
        id: logId,
        actorUid: user.uid,
        targetUid: user.uid,
        action: 'project_created',
        details: truncate(
          `Created ${input.mode} project "${cleanName}" (-1 credit)`,
          BLUEPRINT_LIMITS.AUDIT_DETAILS_MAX
        ),
        creditDelta: -1,
        createdAt: serverTimestamp(),
      });
    });

    return projectId;
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('0 project credits remaining') ||
        error.message.includes('User account record was not found'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, `projects/${projectId}`);
  }
}

/**
 * Explicitly reopens a completed or archived project by transitioning status -> 'active'.
 * Verified by Firestore security rules: strictly requires verified project owner or admin
 * and updates ONLY ['status', 'updatedAt'] while project is archived.
 */
export async function reopenProjectWithAuthorization(
  projectId: string
): Promise<{ previousStatus: ProjectStatus; status: 'active' }> {
  const path = `projects/${projectId}`;
  const projectRef = doc(db, 'projects', projectId);

  try {
    const snap = await getDoc(projectRef);
    if (!snap.exists()) {
      throw new Error('This project no longer exists or could not be accessed.');
    }
    const current = snap.data() as DataProject;
    if (current.status === 'active') {
      return { previousStatus: 'active', status: 'active' };
    }

    await updateDoc(projectRef, {
      status: 'active' as ProjectStatus,
      updatedAt: serverTimestamp(),
    });
    return { previousStatus: current.status, status: 'active' };
  } catch (error) {
    if (error instanceof Error && error.message.includes('no longer exists')) {
      throw error;
    }
    const rawMsg = error instanceof Error ? error.message.toLowerCase() : '';
    if (rawMsg.includes('permission') || rawMsg.includes('insufficient')) {
      throw new Error(
        'Authorization required: only the verified project owner or a platform administrator can reopen this archived project.'
      );
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateProjectWorkspace(
  projectId: string,
  updates: {
    name?: string;
    description?: string;
    status?: ProjectStatus;
    columns?: string[];
    rawRowCount?: number;
    cleanedRowCount?: number;
    issuesFixedCount?: number;
    rawDataPreview?: string;
    cleanedRows?: Record<string, string>[];
    cleaningSummary?: string;
  }
): Promise<void> {
  const path = `projects/${projectId}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (updates.name !== undefined) {
    const trimmed = truncate(updates.name, BLUEPRINT_LIMITS.PROJECT_NAME_MAX);
    if (trimmed) payload.name = trimmed;
  }
  if (updates.description !== undefined) {
    payload.description = truncate(updates.description, BLUEPRINT_LIMITS.PROJECT_DESC_MAX);
  }
  if (updates.status !== undefined) {
    payload.status = updates.status;
  }
  if (updates.columns !== undefined) {
    const safeCols = sanitizeColumns(updates.columns);
    payload.columns = safeCols;
    if (updates.cleanedRows !== undefined) {
      payload.cleanedRows = sanitizeCleanedRows(updates.cleanedRows, safeCols);
    }
  } else if (updates.cleanedRows !== undefined) {
    const inferredCols =
      updates.cleanedRows.length > 0
        ? sanitizeColumns(Object.keys(updates.cleanedRows[0]))
        : [];
    payload.columns = inferredCols;
    payload.cleanedRows = sanitizeCleanedRows(updates.cleanedRows, inferredCols);
  }
  if (updates.rawRowCount !== undefined) {
    payload.rawRowCount = Math.max(0, Math.min(100000, Math.round(updates.rawRowCount)));
  }
  if (updates.cleanedRowCount !== undefined) {
    payload.cleanedRowCount = Math.max(0, Math.min(100000, Math.round(updates.cleanedRowCount)));
  }
  if (updates.issuesFixedCount !== undefined) {
    payload.issuesFixedCount = Math.max(0, Math.min(100000, Math.round(updates.issuesFixedCount)));
  }
  if (updates.rawDataPreview !== undefined) {
    payload.rawDataPreview = truncateUtf8(
      updates.rawDataPreview,
      BLUEPRINT_LIMITS.RAW_DATA_PREVIEW_MAX
    );
  }
  if (updates.cleaningSummary !== undefined) {
    payload.cleaningSummary = truncate(updates.cleaningSummary, BLUEPRINT_LIMITS.CLEANING_SUMMARY_MAX);
  }

  try {
    await updateDoc(doc(db, 'projects', projectId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteProjectById(projectId: string): Promise<void> {
  const path = `projects/${projectId}`;
  try {
    await deleteDoc(doc(db, 'projects', projectId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ============================================================================
// Private Project Files (/projects/{projectId}/files/{fileId})
// ============================================================================
export async function saveProjectFileRecord(
  projectId: string,
  ownerId: string,
  parsed: ParsedFileResponse,
  status: ProjectFileStatus = 'uploaded'
): Promise<string> {
  const fileId = generateSafeId('file');
  const path = `projects/${projectId}/files/${fileId}`;

  const safeSheetNames = (parsed.sheetNames || [])
    .map((s) => truncate(String(s || ''), 80))
    .filter(Boolean)
    .slice(0, BLUEPRINT_LIMITS.MAX_SHEETS);

  const safeFileSize = Math.max(
    1,
    Math.min(BLUEPRINT_LIMITS.MAX_FILE_SIZE_BYTES, Math.round(parsed.fileSize || 1))
  );

  try {
    await setDoc(doc(db, 'projects', projectId, 'files', fileId), {
      id: fileId,
      projectId,
      ownerId,
      fileName:
        truncate(parsed.fileName || 'uploaded-file', BLUEPRINT_LIMITS.FILE_NAME_MAX) ||
        'uploaded-file',
      fileType: parsed.fileType,
      mimeType:
        truncate(
          parsed.mimeType || 'application/octet-stream',
          BLUEPRINT_LIMITS.MIME_TYPE_MAX
        ) || 'application/octet-stream',
      fileSize: safeFileSize,
      sheetNames: safeSheetNames,
      extractedText: truncateUtf8(
        parsed.extractedText || '',
        BLUEPRINT_LIMITS.EXTRACTED_TEXT_MAX
      ),
      extractedRowCount: Math.max(0, Math.min(100000, Math.round(parsed.extractedRowCount || 0))),
      extractedColCount: Math.max(0, Math.min(100, Math.round((parsed.columns || []).length))),
      status,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return fileId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function markProjectFileCleaned(
  projectId: string,
  fileId: string
): Promise<void> {
  const path = `projects/${projectId}/files/${fileId}`;
  try {
    await updateDoc(doc(db, 'projects', projectId, 'files', fileId), {
      status: 'cleaned' as ProjectFileStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteProjectFileRecord(
  projectId: string,
  fileId: string
): Promise<void> {
  const path = `projects/${projectId}/files/${fileId}`;
  try {
    await deleteDoc(doc(db, 'projects', projectId, 'files', fileId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ============================================================================
// Secure Admin Operations (Verified by Firestore Security Rules)
// ============================================================================
export async function adminAdjustUserCredits(
  adminUid: string,
  targetUser: UserProfile,
  delta: number,
  reason: string
): Promise<void> {
  const logId = generateSafeId('log');
  const targetRef = doc(db, 'users', targetUser.uid);
  const logRef = doc(db, 'auditLogs', logId);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(targetRef);
      if (!snap.exists()) {
        throw new Error('Target user account could not be found.');
      }
      const liveUser = snap.data() as UserProfile;
      const { nextCredits, actualDelta } = computeSafeCreditAdjustment(liveUser.credits, delta);

      if (actualDelta === 0) {
        return;
      }

      tx.update(targetRef, {
        credits: nextCredits,
        updatedAt: serverTimestamp(),
      });

      tx.set(logRef, {
        id: logId,
        actorUid: adminUid,
        targetUid: targetUser.uid,
        action: 'admin_credit_grant',
        details: truncate(
          `Admin adjusted credits for ${liveUser.email || targetUser.email} by ${actualDelta >= 0 ? '+' : ''}${actualDelta}: ${reason || 'Manual credit adjustment'}`,
          BLUEPRINT_LIMITS.AUDIT_DETAILS_MAX
        ),
        creditDelta: actualDelta,
        createdAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('could not be found')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

export interface SelfTestCreditResult {
  uid: string;
  email: string;
  previousCredits: number;
  updatedCredits: number;
  logId: string;
  transactionLabel: 'Admin Test Credit +1';
}

/**
 * Adds strictly +1 test credit to the currently authenticated admin's OWN account only.
 * - Derives target UID exclusively from live Firebase Auth (auth.currentUser.uid)
 * - Verifies admin authorization on both client and Firestore Security Rules
 * - Updates ONLY `credits` and `updatedAt` (never plan, subscription, role, or other users)
 * - Records exact immutable transaction history entry: "Admin Test Credit +1"
 * - Confirms the persisted balance from Cloud Firestore server before returning
 */
export async function adminGrantSelfTestCredit(): Promise<SelfTestCreditResult> {
  const authUser = auth.currentUser;
  if (!authUser) {
    throw new Error('Authentication required: sign in to your verified admin account first.');
  }
  if (!authUser.emailVerified) {
    throw new Error(
      'Email verification required: verify your Google/account email before authorizing a test credit.'
    );
  }

  const authorizedAdmin = await checkIsAdminUser(authUser.uid, authUser.email);
  if (!authorizedAdmin) {
    throw new Error(
      'Admin authorization required: only an authorized administrator account can grant a self test credit.'
    );
  }

  const targetUid = authUser.uid;
  const logId = generateSafeId('log');
  const targetRef = doc(db, 'users', targetUid);
  const logRef = doc(db, 'auditLogs', logId);
  const transactionLabel = 'Admin Test Credit +1' as const;

  let previousCredits = 0;
  let expectedNextCredits = 0;

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(targetRef);
      if (!snap.exists()) {
        throw new Error('Authenticated user profile was not found in Cloud Firestore.');
      }

      const liveUser = snap.data() as UserProfile;
      previousCredits = typeof liveUser.credits === 'number' ? liveUser.credits : 0;
      const { nextCredits, actualDelta } = computeSafeCreditAdjustment(previousCredits, 1);

      if (actualDelta !== 1) {
        throw new Error('Account has reached the maximum credit limit and cannot add +1 credit.');
      }

      expectedNextCredits = nextCredits;

      // Update strictly credits + updatedAt (never plan, role, or any other field)
      tx.update(targetRef, {
        credits: nextCredits,
        updatedAt: serverTimestamp(),
      });

      tx.set(logRef, {
        id: logId,
        actorUid: targetUid,
        targetUid,
        action: 'admin_credit_grant',
        details: transactionLabel,
        creditDelta: 1,
        createdAt: serverTimestamp(),
      });
    });

    // Confirm persisted server balance directly from Cloud Firestore after commit
    let confirmedCredits = expectedNextCredits;
    try {
      const confirmedSnap = await getDocFromServer(targetRef);
      if (confirmedSnap.exists()) {
        const confirmedData = confirmedSnap.data() as UserProfile;
        if (typeof confirmedData.credits === 'number') {
          confirmedCredits = confirmedData.credits;
        }
      }
    } catch {
      // Transaction already committed on backend; keep transactional nextCredits
    }

    return {
      uid: targetUid,
      email: authUser.email || '',
      previousCredits,
      updatedCredits: confirmedCredits,
      logId,
      transactionLabel,
    };
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('Authentication required') ||
        error.message.includes('Admin authorization required') ||
        error.message.includes('Email verification required') ||
        error.message.includes('maximum credit limit') ||
        error.message.includes('was not found'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUid}`);
  }
}

export async function adminUpdateUserPlan(
  adminUid: string,
  targetUser: UserProfile,
  newPlan: PlanTier
): Promise<void> {
  const logId = generateSafeId('log');
  const batch = writeBatch(db);

  batch.update(doc(db, 'users', targetUser.uid), {
    plan: newPlan,
    updatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminUid,
    targetUid: targetUser.uid,
    action: 'admin_plan_change',
    details: truncate(
      `Admin updated ${targetUser.email} plan from ${targetUser.plan} to ${newPlan}`,
      BLUEPRINT_LIMITS.AUDIT_DETAILS_MAX
    ),
    creditDelta: 0,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

export async function adminSetUserRole(
  adminUid: string,
  targetUser: UserProfile,
  newRole: UserRole
): Promise<void> {
  const logId = generateSafeId('log');
  const batch = writeBatch(db);

  batch.update(doc(db, 'users', targetUser.uid), {
    role: newRole,
    updatedAt: serverTimestamp(),
  });

  if (newRole === 'admin') {
    batch.set(doc(db, 'admins', targetUser.uid), {
      uid: targetUser.uid,
      email: targetUser.email,
      grantedBy: adminUid,
      createdAt: serverTimestamp(),
    });
  } else if (targetUser.uid !== adminUid) {
    batch.delete(doc(db, 'admins', targetUser.uid));
  }

  batch.set(doc(db, 'auditLogs', logId), {
    id: logId,
    actorUid: adminUid,
    targetUid: targetUser.uid,
    action: 'admin_role_change',
    details: truncate(
      `Admin set role for ${targetUser.email} to ${newRole}`,
      BLUEPRINT_LIMITS.AUDIT_DETAILS_MAX
    ),
    creditDelta: 0,
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUser.uid}`);
  }
}

export async function adminUpdateProjectStatus(
  project: DataProject,
  status: ProjectStatus
): Promise<void> {
  const path = `projects/${project.id}`;
  try {
    await updateDoc(doc(db, 'projects', project.id), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// ============================================================================
// Private AI Support History (/users/{userId}/supportMessages/{messageId})
// & Contact Admin Escalation Tickets (/supportTickets/{ticketId})
// ============================================================================
export async function saveSupportMessage(
  ownerId: string,
  input: {
    role: 'user' | 'assistant';
    language: SupportLanguage;
    text: string;
    screenshotName?: string;
    screenshotPreview?: string;
    detectedError?: string;
    rootCause?: string;
    severity?: SupportSeverity;
    steps?: SupportStep[];
    flowchart?: SupportFlowchart | null;
    suggestedActions?: SupportSuggestedAction[];
    needsAdminEscalation?: boolean;
  }
): Promise<string> {
  const messageId = generateSafeId('msg');
  const path = `users/${ownerId}/supportMessages/${messageId}`;

  const stepsJson = input.steps && input.steps.length > 0
    ? truncateUtf8(JSON.stringify(input.steps), 11800)
    : '';
  const flowchartJson = input.flowchart
    ? truncateUtf8(JSON.stringify(input.flowchart), 11800)
    : '';
  const suggestedActionsJson =
    input.suggestedActions && input.suggestedActions.length > 0
      ? truncateUtf8(JSON.stringify(input.suggestedActions), 5800)
      : '';

  const previewCandidate = input.screenshotPreview || '';
  const safePreview =
    UTF8_ENCODER.encode(previewCandidate).length <= 88000 ? previewCandidate : '';

  try {
    await setDoc(doc(db, 'users', ownerId, 'supportMessages', messageId), {
      id: messageId,
      ownerId,
      role: input.role,
      language: input.language,
      text: truncateUtf8(input.text || '', 11800),
      screenshotName: truncate(input.screenshotName || '', 200),
      screenshotPreview: safePreview,
      detectedError: truncate(input.detectedError || '', 500),
      rootCause: truncate(input.rootCause || '', 2000),
      severity: input.severity || 'info',
      stepsJson: stepsJson.length <= 12000 ? stepsJson : '',
      flowchartJson: flowchartJson.length <= 12000 ? flowchartJson : '',
      suggestedActionsJson: suggestedActionsJson.length <= 6000 ? suggestedActionsJson : '',
      needsAdminEscalation: Boolean(input.needsAdminEscalation),
      createdAt: serverTimestamp(),
    });
    return messageId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function clearUserSupportHistory(
  ownerId: string,
  messageIds: string[]
): Promise<void> {
  if (messageIds.length === 0) return;
  const path = `users/${ownerId}/supportMessages`;
  try {
    // Delete in batches of up to 400
    for (let i = 0; i < messageIds.length; i += 400) {
      const chunk = messageIds.slice(i, i + 400);
      const batch = writeBatch(db);
      chunk.forEach((msgId) => {
        batch.delete(doc(db, 'users', ownerId, 'supportMessages', msgId));
      });
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createSupportTicket(
  user: UserProfile,
  input: {
    language: SupportLanguage;
    subject: string;
    description: string;
    errorContext?: string;
  }
): Promise<string> {
  const cleanSubject = truncate(input.subject, 160);
  const cleanDesc = truncate(input.description, 4000);
  if (!cleanSubject) {
    throw new Error('Please enter a subject for your support request.');
  }
  if (!cleanDesc) {
    throw new Error('Please describe the issue so an admin can help.');
  }

  const ticketId = generateSafeId('tkt');
  const path = `supportTickets/${ticketId}`;
  const safeName = truncate(user.displayName || user.email.split('@')[0] || 'User', 100) || 'User';

  try {
    await setDoc(doc(db, 'supportTickets', ticketId), {
      id: ticketId,
      ownerId: user.uid,
      userEmail: user.email,
      userName: safeName,
      language: input.language,
      subject: cleanSubject,
      description: cleanDesc,
      errorContext: truncate(input.errorContext || '', 2000),
      status: 'open' as SupportTicketStatus,
      adminResponse: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ticketId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function adminUpdateSupportTicket(
  ticket: SupportTicket,
  updates: {
    status: SupportTicketStatus;
    adminResponse: string;
  }
): Promise<void> {
  const path = `supportTickets/${ticket.id}`;
  try {
    await updateDoc(doc(db, 'supportTickets', ticket.id), {
      status: updates.status,
      adminResponse: truncate(updates.adminResponse, 4000),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
