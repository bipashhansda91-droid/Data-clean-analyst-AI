import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { UserProfile } from '../types';

const store = new Map<string, Record<string, unknown>>();

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
  return {
    ...actual,
    doc: (_db: unknown, collectionName: string, docId: string) => ({
      path: `${collectionName}/${docId}`,
      id: docId,
    }),
    serverTimestamp: () => ({ __mockServerTimestamp: true }),
    runTransaction: async (
      _db: unknown,
      updateFn: (tx: {
        get: (ref: { path: string }) => Promise<{ exists: () => boolean; data: () => Record<string, unknown> | undefined }>;
        set: (ref: { path: string }, data: Record<string, unknown>) => void;
        update: (ref: { path: string }, patch: Record<string, unknown>) => void;
      }) => Promise<unknown>
    ) => {
      const pendingWrites: Array<{ type: 'set' | 'update'; path: string; data: Record<string, unknown> }> = [];
      const tx = {
        get: async (ref: { path: string }) => {
          const val = store.get(ref.path);
          return {
            exists: () => val !== undefined,
            data: () => (val ? { ...val } : undefined),
          };
        },
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          pendingWrites.push({ type: 'set', path: ref.path, data });
        },
        update: (ref: { path: string }, patch: Record<string, unknown>) => {
          pendingWrites.push({ type: 'update', path: ref.path, data: patch });
        },
      };

      const res = await updateFn(tx);

      // Commit atomically only if updateFn did not throw
      for (const w of pendingWrites) {
        if (w.type === 'set') {
          store.set(w.path, { ...w.data });
        } else {
          const prev = store.get(w.path) || {};
          store.set(w.path, { ...prev, ...w.data });
        }
      }
      return res;
    },
  };
});

import { createProjectWithCreditDeduction } from './firestoreService';

const SAFE_TEST_USER: UserProfile = {
  uid: 'safe_test_user_01',
  email: 'safe.test@example.com',
  displayName: 'Safe Test Account',
  photoURL: '',
  role: 'user',
  plan: 'free',
  credits: 3,
  totalProjectsCreated: 0,
  referralCode: 'DCTEST01',
  referredBy: '',
  referralCount: 0,
  createdAt: null,
  updatedAt: null,
};

describe('createProjectWithCreditDeduction — Safe Test Account Credit Verification', () => {
  beforeEach(() => {
    store.clear();
    store.set('users/safe_test_user_01', {
      ...SAFE_TEST_USER,
      credits: 3,
      totalProjectsCreated: 0,
    });
  });

  it('deducts exactly 1 credit (3 -> 2), saves parsed CSV data, logs audit trail, and prevents double deduction on retry', async () => {
    const creditsBefore = Number(store.get('users/safe_test_user_01')?.credits);
    expect(creditsBefore).toBe(3);

    const projectId = await createProjectWithCreditDeduction(SAFE_TEST_USER, {
      idempotencyProjectId: 'proj_safe_verify_001',
      name: 'Safe Test CSV Project',
      description: 'Testing atomic project creation and single credit deduction',
      mode: 'clean',
      rawDataPreview: 'Name,City,PIN\nRahul,Kolkata,700001',
      columns: ['Name', 'City', 'PIN'],
      cleanedRows: [{ Name: 'Rahul', City: 'Kolkata', PIN: '700001' }],
      rawRowCount: 1,
      cleanedRowCount: 1,
      cleaningSummary: 'Parsed CSV file "test.csv"',
    });

    expect(projectId).toBe('proj_safe_verify_001');
    expect(store.get('users/safe_test_user_01')?.credits).toBe(2);
    expect(store.get('users/safe_test_user_01')?.totalProjectsCreated).toBe(1);
    expect(store.get('projects/proj_safe_verify_001')?.ownerId).toBe('safe_test_user_01');
    expect(store.get('projects/proj_safe_verify_001')?.columns).toEqual(['Name', 'City', 'PIN']);
    expect(store.get('auditLogs/log_proj_safe_verify_001')?.creditDelta).toBe(-1);

    // Retry with identical idempotencyProjectId — must NOT deduct a second credit
    const retryProjectId = await createProjectWithCreditDeduction(SAFE_TEST_USER, {
      idempotencyProjectId: 'proj_safe_verify_001',
      name: 'Safe Test CSV Project',
      description: 'Testing atomic project creation and single credit deduction',
      mode: 'clean',
      rawDataPreview: 'Name,City,PIN\nRahul,Kolkata,700001',
      columns: ['Name', 'City', 'PIN'],
      cleanedRows: [{ Name: 'Rahul', City: 'Kolkata', PIN: '700001' }],
    });

    expect(retryProjectId).toBe('proj_safe_verify_001');
    expect(store.get('users/safe_test_user_01')?.credits).toBe(2);
    expect(store.get('users/safe_test_user_01')?.totalProjectsCreated).toBe(1);
  });

  it('rejects project creation when live server balance is 0 without creating a project or going negative', async () => {
    store.set('users/safe_test_user_01', {
      ...SAFE_TEST_USER,
      credits: 0,
      totalProjectsCreated: 2,
    });

    await expect(
      createProjectWithCreditDeduction(SAFE_TEST_USER, {
        idempotencyProjectId: 'proj_zero_credits',
        name: 'Zero Credit Attempt',
        description: '',
        mode: 'clean',
      })
    ).rejects.toThrow(/0 project credits remaining/i);

    expect(store.get('projects/proj_zero_credits')).toBeUndefined();
    expect(store.get('users/safe_test_user_01')?.credits).toBe(0);
    expect(store.get('users/safe_test_user_01')?.totalProjectsCreated).toBe(2);
  });
});
