import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  setPersistence: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  updateProfile: vi.fn(),
  sendEmailVerification: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
  browserLocalPersistence: { type: 'LOCAL' },
  browserSessionPersistence: { type: 'SESSION' },
}));

vi.mock('firebase/auth', () => ({
  browserLocalPersistence: mocks.browserLocalPersistence,
  browserSessionPersistence: mocks.browserSessionPersistence,
  setPersistence: mocks.setPersistence,
  signInWithEmailAndPassword: mocks.signInWithEmailAndPassword,
  createUserWithEmailAndPassword: mocks.createUserWithEmailAndPassword,
  updateProfile: mocks.updateProfile,
  sendEmailVerification: mocks.sendEmailVerification,
  sendPasswordResetEmail: mocks.sendPasswordResetEmail,
  signInWithPopup: mocks.signInWithPopup,
  signOut: mocks.signOut,
}));

vi.mock('../firebase', () => ({
  auth: { currentUser: null },
  googleProvider: { providerId: 'google.com' },
}));

import {
  applyAuthPersistence,
  loginWithEmailPassword,
  loginWithGoogle,
  logoutUser,
  mapFirebaseAuthError,
  registerWithEmailPassword,
  requestPasswordReset,
} from './authService';
import {
  evaluatePasswordStrength,
  validateConfirmPassword,
  validateEmail,
  validateFullName,
  validateSignupPassword,
} from '../utils/authValidation';

describe('authValidation & authService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.setPersistence.mockResolvedValue(undefined);
  });

  it('validates email, full name, password policy, and confirmation matching', () => {
    expect(validateEmail('invalid-email')).toBeTruthy();
    expect(validateEmail('user@example.com')).toBeNull();
    expect(validateFullName('A')).toBeTruthy();
    expect(validateFullName('Alex Morgan')).toBeNull();
    expect(validateSignupPassword('weak')).toBeTruthy();
    expect(validateSignupPassword('StrongPass9')).toBeNull();
    expect(validateConfirmPassword('StrongPass9', 'Mismatch9')).toBeTruthy();
    expect(validateConfirmPassword('StrongPass9', 'StrongPass9')).toBeNull();
  });

  it('evaluates password strength levels accurately', () => {
    expect(evaluatePasswordStrength('').score).toBe(0);
    expect(evaluatePasswordStrength('abc').score).toBe(1);
    expect(evaluatePasswordStrength('StrongPass9').score).toBe(3);
    expect(evaluatePasswordStrength('StrongPass9!').score).toBe(4);
    expect(evaluatePasswordStrength('StrongPass9!').meetsMinimumPolicy).toBe(true);
  });

  it('maps Firebase auth error codes safely without exposing account existence on login', () => {
    const wrongCred = mapFirebaseAuthError({ code: 'auth/user-not-found' }, 'login');
    expect(wrongCred.message).toContain('Invalid email or password');

    const dupEmail = mapFirebaseAuthError({ code: 'auth/email-already-in-use' }, 'signup');
    expect(dupEmail.message).toContain('already exists');

    const notAllowed = mapFirebaseAuthError({ code: 'auth/operation-not-allowed' }, 'login');
    expect(notAllowed.requiresConsoleConfig).toBe(true);
  });

  it('applies browserLocalPersistence when rememberMe is true and browserSessionPersistence when false', async () => {
    await applyAuthPersistence(true);
    expect(mocks.setPersistence).toHaveBeenLastCalledWith(
      expect.anything(),
      mocks.browserLocalPersistence
    );

    await applyAuthPersistence(false);
    expect(mocks.setPersistence).toHaveBeenLastCalledWith(
      expect.anything(),
      mocks.browserSessionPersistence
    );
  });

  it('signs in with normalized email and password', async () => {
    mocks.signInWithEmailAndPassword.mockResolvedValue({
      user: { uid: 'u1', email: 'alex@example.com', emailVerified: true },
    });

    const result = await loginWithEmailPassword({
      email: '  Alex@Example.COM ',
      password: 'Password1',
      rememberMe: true,
    });

    expect(mocks.signInWithEmailAndPassword).toHaveBeenCalledWith(
      expect.anything(),
      'alex@example.com',
      'Password1'
    );
    expect(result.emailVerified).toBe(true);
  });

  it('registers a new user, updates profile displayName, and sends verification email', async () => {
    const fakeUser = { uid: 'u2', email: 'new@example.com', emailVerified: false };
    mocks.createUserWithEmailAndPassword.mockResolvedValue({ user: fakeUser });
    mocks.updateProfile.mockResolvedValue(undefined);
    mocks.sendEmailVerification.mockResolvedValue(undefined);

    const result = await registerWithEmailPassword({
      fullName: 'Alex Morgan',
      email: 'NEW@Example.com',
      password: 'StrongPass9',
      rememberMe: true,
    });

    expect(mocks.createUserWithEmailAndPassword).toHaveBeenCalledWith(
      expect.anything(),
      'new@example.com',
      'StrongPass9'
    );
    expect(mocks.updateProfile).toHaveBeenCalledWith(fakeUser, { displayName: 'Alex Morgan' });
    expect(mocks.sendEmailVerification).toHaveBeenCalledWith(fakeUser);
    expect(result.verificationEmailSent).toBe(true);
  });

  it('prevents email enumeration when requesting password reset for unknown emails', async () => {
    mocks.sendPasswordResetEmail.mockRejectedValue({ code: 'auth/user-not-found' });
    const result = await requestPasswordReset('unknown@example.com');
    expect(result).toEqual({ sent: true });
  });

  it('supports Google popup sign-in and logout', async () => {
    mocks.signInWithPopup.mockResolvedValue({ user: { uid: 'g1' } });
    mocks.signOut.mockResolvedValue(undefined);

    const res = await loginWithGoogle({ rememberMe: false });
    expect(res.user.uid).toBe('g1');

    await logoutUser();
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });
});
