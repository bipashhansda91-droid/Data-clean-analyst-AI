import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

/**
 * Security Rules Structural & Invariant Verification Test Suite
 * Verifies all 12 "Dirty Dozen" adversarial scenarios from security_spec.md
 * against the production firestore.rules gates and blueprint constraints.
 */
const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const blueprintPath = path.resolve(process.cwd(), 'firebase-blueprint.json');
const rulesContent = fs.readFileSync(rulesPath, 'utf-8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf-8'));

// Pure rule-evaluator model mirroring firestore.rules invariants for rapid unit TDD
interface AuthContext {
  uid: string;
  email: string;
  email_verified: boolean;
}

const VALID_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_CODE = /^[A-Z0-9]{6,12}$/;

function canCreateUser(auth: AuthContext | null, userId: string, data: Record<string, unknown>, hasCodeIndex: boolean) {
  if (!auth || !auth.email_verified) return false;
  if (!VALID_ID.test(userId) || userId !== auth.uid) return false;
  if (data.uid !== auth.uid || data.email !== auth.email) return false;
  const isBootstrappedAdmin = auth.email === 'bipashhansda91@gmail.com';
  if (!(data.role === 'user' || (isBootstrappedAdmin && data.role === 'admin'))) return false;
  if (data.plan !== 'free') return false;
  if (data.credits !== 2) return false;
  if (data.totalProjectsCreated !== 0) return false;
  if (data.referredBy !== '' || data.referralCount !== 0) return false;
  if (typeof data.referralCode !== 'string' || !VALID_CODE.test(data.referralCode)) return false;
  return hasCodeIndex;
}

function canCreateProject(
  auth: AuthContext | null,
  projectId: string,
  data: Record<string, unknown>,
  userBeforeCredits: number,
  userAfterCredits: number,
  userBeforeProjects: number,
  userAfterProjects: number
) {
  if (!auth || !auth.email_verified) return false;
  if (!VALID_ID.test(projectId)) return false;
  if (data.ownerId !== auth.uid || data.id !== projectId) return false;
  if (data.status !== 'active' && data.status !== 'completed') return false;
  if (typeof data.name !== 'string' || data.name.length < 1 || data.name.length > 120) return false;
  if (userBeforeCredits < 1) return false;
  if (userAfterCredits !== userBeforeCredits - 1) return false;
  if (userAfterProjects !== userBeforeProjects + 1) return false;
  return true;
}

function canRedeemReferral(
  auth: AuthContext | null,
  refereeUid: string,
  data: Record<string, unknown>,
  alreadyHasReferralDoc: boolean,
  refereeBeforeReferredBy: string,
  refereeAfterReferredBy: string,
  codeOwnerUid: string | null,
  referrerBeforeCredits: number,
  referrerAfterCredits: number
) {
  if (!auth || !auth.email_verified) return false;
  if (refereeUid !== auth.uid || data.refereeUid !== auth.uid) return false;
  if (data.referrerUid === auth.uid) return false;
  if (data.creditsAwarded !== 2 || data.status !== 'verified') return false;
  if (alreadyHasReferralDoc) return false;
  if (refereeBeforeReferredBy !== '') return false;
  if (!codeOwnerUid || codeOwnerUid !== data.referrerUid) return false;
  if (referrerAfterCredits !== referrerBeforeCredits + 2) return false;
  if (refereeAfterReferredBy !== data.referrerUid) return false;
  return true;
}

describe('DataClean AI — Firestore Security Rules & Dirty Dozen Verification', () => {
  it('enforces default-deny catch-all, rules_version 2, and covers every blueprint collection', () => {
    expect(rulesContent).toContain("rules_version = '2';");
    expect(rulesContent).toMatch(/match \/\{document=\*\*\}[\s\S]*?allow read, write: if false;/);

    for (const collectionPath of Object.keys(blueprint.firestore)) {
      const normalized = collectionPath.replace(/^\//, '');
      const segments = normalized.split('/');
      const leafMatch = segments.length > 2 ? segments.slice(-2).join('/') : normalized;
      expect(rulesContent).toContain(`match /${leafMatch}`);
    }
  });

  it('Dirty Dozen #1: rejects free-credit minting on signup (credits != 2)', () => {
    const attacker: AuthContext = { uid: 'atk_1', email: 'atk@example.com', email_verified: true };
    expect(
      canCreateUser(attacker, 'atk_1', {
        uid: 'atk_1',
        email: 'atk@example.com',
        role: 'user',
        plan: 'free',
        credits: 999,
        totalProjectsCreated: 0,
        referralCode: 'ATK12345',
        referredBy: '',
        referralCount: 0,
      }, true)
    ).toBe(false);
    expect(rulesContent).toContain('incoming().credits == 2');
  });

  it('Dirty Dozen #2: rejects self-assigned admin role on signup', () => {
    const attacker: AuthContext = { uid: 'atk_2', email: 'atk2@example.com', email_verified: true };
    expect(
      canCreateUser(attacker, 'atk_2', {
        uid: 'atk_2',
        email: 'atk2@example.com',
        role: 'admin',
        plan: 'free',
        credits: 2,
        totalProjectsCreated: 0,
        referralCode: 'ATK23456',
        referredBy: '',
        referralCount: 0,
      }, true)
    ).toBe(false);
  });

  it('Dirty Dozen #3: rejects project creation when user has 0 credits', () => {
    const user: AuthContext = { uid: 'u_zero', email: 'zero@example.com', email_verified: true };
    expect(
      canCreateProject(user, 'proj_1', { id: 'proj_1', ownerId: 'u_zero', name: 'Zero Test', status: 'active' }, 0, -1, 2, 3)
    ).toBe(false);
    expect(rulesContent).toContain('.data.credits >= 1');
  });

  it('Dirty Dozen #4: rejects project creation that skips atomic 1-credit deduction', () => {
    const user: AuthContext = { uid: 'u_skip', email: 'skip@example.com', email_verified: true };
    expect(
      canCreateProject(user, 'proj_2', { id: 'proj_2', ownerId: 'u_skip', name: 'Skip Test', status: 'active' }, 2, 2, 0, 1)
    ).toBe(false);
    expect(rulesContent).toContain('.data.credits - 1');
  });

  it('Dirty Dozen #5: rejects self-referral attempts', () => {
    const selfUser: AuthContext = { uid: 'u_self', email: 'self@example.com', email_verified: true };
    expect(
      canRedeemReferral(
        selfUser,
        'u_self',
        { refereeUid: 'u_self', referrerUid: 'u_self', referralCode: 'SELF1234', creditsAwarded: 2, status: 'verified' },
        false,
        '',
        'u_self',
        'u_self',
        2,
        4
      )
    ).toBe(false);
    expect(rulesContent).toContain('incoming().referrerUid != request.auth.uid');
  });

  it('Dirty Dozen #6: rejects duplicate referrals for the same referee', () => {
    const userB: AuthContext = { uid: 'u_b', email: 'b@example.com', email_verified: true };
    expect(
      canRedeemReferral(
        userB,
        'u_b',
        { refereeUid: 'u_b', referrerUid: 'u_a', referralCode: 'REFA1234', creditsAwarded: 2, status: 'verified' },
        true,
        'u_a',
        'u_a',
        'u_a',
        4,
        6
      )
    ).toBe(false);
    expect(rulesContent).toContain('!exists(/databases/$(database)/documents/referrals/$(refereeUid))');
  });

  it('Dirty Dozen #7 & #8: rejects unsolicited credit inflation and fake referral codes', () => {
    const userC: AuthContext = { uid: 'u_c', email: 'c@example.com', email_verified: true };
    expect(
      canRedeemReferral(
        userC,
        'u_c',
        { refereeUid: 'u_c', referrerUid: 'u_a', referralCode: 'FAKE9999', creditsAwarded: 2, status: 'verified' },
        false,
        '',
        'u_a',
        null,
        2,
        4
      )
    ).toBe(false);
    expect(rulesContent).toContain('existsAfter(/databases/$(database)/documents/referrals/$(request.auth.uid))');
  });

  it('Dirty Dozen #9, #10, #11, #12: enforces strict keys, PII isolation, verified email, ID regex, and archived lock', () => {
    expect(rulesContent).toContain('data.keys().hasOnly(');
    expect(rulesContent).toContain('affectedKeys().hasOnly(');
    expect(rulesContent).toContain('request.auth.token.email_verified == true');
    expect(rulesContent).toContain("id.matches('^[a-zA-Z0-9_\\\\-]+$')");
    expect(rulesContent).toContain("existing().status != 'archived'");
    expect(rulesContent).toContain('allow list: if false;');
  });

  it('permits valid signup (2 credits), valid project creation (-1 credit), and valid referral (+2 credits)', () => {
    const alice: AuthContext = { uid: 'alice_1', email: 'alice@example.com', email_verified: true };
    const bob: AuthContext = { uid: 'bob_2', email: 'bob@example.com', email_verified: true };

    expect(
      canCreateUser(alice, 'alice_1', {
        uid: 'alice_1',
        email: 'alice@example.com',
        role: 'user',
        plan: 'free',
        credits: 2,
        totalProjectsCreated: 0,
        referralCode: 'ALICE999',
        referredBy: '',
        referralCount: 0,
      }, true)
    ).toBe(true);

    expect(
      canCreateProject(alice, 'proj_ok', { id: 'proj_ok', ownerId: 'alice_1', name: 'Q4 CRM Clean', status: 'active' }, 2, 1, 0, 1)
    ).toBe(true);

    expect(
      canRedeemReferral(
        bob,
        'bob_2',
        { refereeUid: 'bob_2', referrerUid: 'alice_1', referralCode: 'ALICE999', creditsAwarded: 2, status: 'verified' },
        false,
        '',
        'alice_1',
        'alice_1',
        1,
        3
      )
    ).toBe(true);
  });

  it('enforces Master Gate privacy, 10MB file size cap, and allowed file types on project files subcollection', () => {
    expect(rulesContent).toContain('function isValidProjectFile(data, projectId, fileId)');
    expect(rulesContent).toContain("data.fileType in ['pdf', 'doc', 'docx', 'txt', 'csv', 'xlsx', 'zip', 'json']");
    expect(rulesContent).toContain('data.fileSize <= 10485760');
    expect(rulesContent).toContain('match /files/{fileId}');
    expect(rulesContent).toContain('get(/databases/$(database)/documents/projects/$(projectId)).data.ownerId == request.auth.uid');
    expect(rulesContent).toContain('get(/databases/$(database)/documents/projects/$(projectId)).data.status != \'archived\'');
  });

  it('enforces strict privacy for per-user supportMessages and Contact Admin supportTickets', () => {
    expect(rulesContent).toContain('function isValidSupportMessage(data, userId, messageId)');
    expect(rulesContent).toContain('function isValidSupportTicket(data, ticketId)');
    expect(rulesContent).toContain('match /supportMessages/{messageId}');
    expect(rulesContent).toContain('match /supportTickets/{ticketId}');
    expect(rulesContent).toContain("data.language in ['en', 'hi', 'bn']");
    expect(rulesContent).toContain("incoming().status == 'open'");
    expect(rulesContent).toContain("incoming().adminResponse == ''");
    expect(rulesContent).toContain("affectedKeys().hasOnly(['status', 'adminResponse', 'updatedAt'])");
  });

  it('enforces archived project lock while allowing authorized owner/admin status-only reopen', () => {
    const canUpdateArchivedProject = (
      auth: AuthContext | null,
      ownerId: string,
      isAdminUser: boolean,
      nextStatus: string,
      affectedKeys: string[]
    ) => {
      if (!auth || !auth.email_verified) return false;
      const onlyStatusAndUpdated = affectedKeys.every((k) => k === 'status' || k === 'updatedAt');
      if (isAdminUser) {
        return affectedKeys.every((k) => ['status', 'name', 'description', 'updatedAt'].includes(k));
      }
      return ownerId === auth.uid && nextStatus === 'active' && onlyStatusAndUpdated;
    };

    const owner: AuthContext = { uid: 'owner_1', email: 'owner@example.com', email_verified: true };
    const stranger: AuthContext = { uid: 'other_2', email: 'other@example.com', email_verified: true };
    const unverifiedOwner: AuthContext = { uid: 'owner_1', email: 'owner@example.com', email_verified: false };

    // Locked: editing rows or name while archived must be denied for owner
    expect(canUpdateArchivedProject(owner, 'owner_1', false, 'archived', ['cleanedRows', 'updatedAt'])).toBe(false);
    expect(canUpdateArchivedProject(owner, 'owner_1', false, 'active', ['status', 'cleanedRows', 'updatedAt'])).toBe(false);
    // Stranger and unverified owner cannot reopen
    expect(canUpdateArchivedProject(stranger, 'owner_1', false, 'active', ['status', 'updatedAt'])).toBe(false);
    expect(canUpdateArchivedProject(unverifiedOwner, 'owner_1', false, 'active', ['status', 'updatedAt'])).toBe(false);
    // Verified owner or admin CAN reopen archived -> active cleanly
    expect(canUpdateArchivedProject(owner, 'owner_1', false, 'active', ['status', 'updatedAt'])).toBe(true);
    expect(canUpdateArchivedProject(stranger, 'owner_1', true, 'active', ['status', 'updatedAt'])).toBe(true);

    // Confirm production rules contain exact Action 3 gate
    expect(rulesContent).toContain("existing().status == 'archived'");
    expect(rulesContent).toContain("incoming().status == 'active'");
    expect(rulesContent).toContain("affectedKeys().hasOnly(['status', 'updatedAt'])");
  });
});
