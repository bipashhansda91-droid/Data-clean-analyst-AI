import {
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { auth, googleProvider } from '../firebase';
import {
  normalizeEmail,
  validateEmail,
  validateFullName,
  validateLoginPassword,
  validateSignupPassword,
} from '../utils/authValidation';

export type AuthErrorContext = 'login' | 'signup' | 'google' | 'reset' | 'verification';

export interface MappedAuthError {
  message: string;
  code: string;
  requiresConsoleConfig?: boolean;
}

/**
 * Safely maps Firebase Auth error codes into user-friendly, security-conscious messages.
 * Avoids revealing whether an account exists during login failures.
 */
export function mapFirebaseAuthError(
  err: unknown,
  context: AuthErrorContext
): MappedAuthError {
  const code =
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : 'auth/unknown';

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      if (context === 'login') {
        return {
          code,
          message: 'Invalid email or password. Please check your credentials and try again.',
        };
      }
      return {
        code,
        message: 'We could not verify those credentials. Please check your details and try again.',
      };

    case 'auth/email-already-in-use':
      return {
        code,
        message:
          'An account with this email address already exists. Please log in or use Forgot Password to recover access.',
      };

    case 'auth/invalid-email':
      return {
        code,
        message: 'Please enter a valid email address.',
      };

    case 'auth/weak-password':
      return {
        code,
        message:
          'Password is too weak. Use at least 8 characters with uppercase, lowercase, and numbers.',
      };

    case 'auth/too-many-requests':
      return {
        code,
        message:
          'Too many authentication attempts in a short period. Please wait a few minutes before trying again.',
      };

    case 'auth/user-disabled':
      return {
        code,
        message: 'This account has been disabled. Please contact support for assistance.',
      };

    case 'auth/operation-not-allowed':
      return {
        code,
        requiresConsoleConfig: true,
        message:
          'Email/Password sign-in is not yet enabled in Firebase Authentication. Enable "Email/Password" in Firebase Console → Authentication → Sign-in method, or use Continue with Google.',
      };

    case 'auth/popup-closed-by-user':
      return {
        code,
        message: 'Google sign-in window was closed before finishing. Please try again.',
      };

    case 'auth/cancelled-popup-request':
      return {
        code,
        message: 'A sign-in window is already open. Please finish signing in there.',
      };

    case 'auth/popup-blocked':
      return {
        code,
        message:
          'Your browser blocked the Google sign-in popup. Allow popups for this site and try again.',
      };

    case 'auth/account-exists-with-different-credential':
      return {
        code,
        message:
          'An account already exists with this email using a different sign-in method. Try logging in with Email & Password or Google.',
      };

    case 'auth/network-request-failed':
      return {
        code,
        message:
          'Network error while connecting to authentication service. Check your connection and retry.',
      };

    case 'auth/requires-recent-login':
      return {
        code,
        message: 'For your security, please sign in again to complete this action.',
      };

    default: {
      const fallback =
        err instanceof Error && err.message && !err.message.startsWith('Firebase:')
          ? err.message
          : 'Unable to complete authentication right now. Please try again.';
      return { code, message: fallback };
    }
  }
}

export async function applyAuthPersistence(rememberMe: boolean): Promise<void> {
  try {
    await setPersistence(
      auth,
      rememberMe ? browserLocalPersistence : browserSessionPersistence
    );
  } catch {
    // Some restricted iframe/incognito contexts fall back to in-memory persistence automatically
  }
}

export async function loginWithEmailPassword(params: {
  email: string;
  password: string;
  rememberMe: boolean;
}): Promise<{ user: User; emailVerified: boolean }> {
  const emailErr = validateEmail(params.email);
  if (emailErr) throw new Error(emailErr);
  const pwdErr = validateLoginPassword(params.password);
  if (pwdErr) throw new Error(pwdErr);

  await applyAuthPersistence(params.rememberMe);
  const credential = await signInWithEmailAndPassword(
    auth,
    normalizeEmail(params.email),
    params.password
  );
  return {
    user: credential.user,
    emailVerified: Boolean(credential.user.emailVerified),
  };
}

export async function registerWithEmailPassword(params: {
  fullName: string;
  email: string;
  password: string;
  rememberMe: boolean;
}): Promise<{ user: User; verificationEmailSent: boolean }> {
  const nameErr = validateFullName(params.fullName);
  if (nameErr) throw new Error(nameErr);
  const emailErr = validateEmail(params.email);
  if (emailErr) throw new Error(emailErr);
  const pwdErr = validateSignupPassword(params.password);
  if (pwdErr) throw new Error(pwdErr);

  await applyAuthPersistence(params.rememberMe);
  const credential = await createUserWithEmailAndPassword(
    auth,
    normalizeEmail(params.email),
    params.password
  );

  const trimmedName = params.fullName.trim();
  try {
    await updateProfile(credential.user, { displayName: trimmedName });
  } catch {
    // Display name fallback is also passed directly during Firestore profile creation
  }

  let verificationEmailSent = false;
  try {
    await sendEmailVerification(credential.user);
    verificationEmailSent = true;
  } catch {
    verificationEmailSent = false;
  }

  return {
    user: credential.user,
    verificationEmailSent,
  };
}

export async function loginWithGoogle(params: { rememberMe: boolean }): Promise<{ user: User }> {
  await applyAuthPersistence(params.rememberMe);
  const credential = await signInWithPopup(auth, googleProvider);
  return { user: credential.user };
}

export async function requestPasswordReset(email: string): Promise<{ sent: true }> {
  const emailErr = validateEmail(email);
  if (emailErr) throw new Error(emailErr);

  try {
    await sendPasswordResetEmail(auth, normalizeEmail(email));
    return { sent: true };
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    // Prevent email enumeration: report generic success when user-not-found is returned
    if (code === 'auth/user-not-found') {
      return { sent: true };
    }
    throw err;
  }
}

export async function resendVerificationEmail(user: User): Promise<void> {
  await sendEmailVerification(user);
}

export async function refreshEmailVerificationStatus(user: User): Promise<boolean> {
  await user.reload();
  await user.getIdToken(true);
  return Boolean(auth.currentUser?.emailVerified ?? user.emailVerified);
}

export async function logoutUser(): Promise<void> {
  await signOut(auth);
}
