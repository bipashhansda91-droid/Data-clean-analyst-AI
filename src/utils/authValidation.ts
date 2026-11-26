import { BLUEPRINT_LIMITS } from '../types';

export interface PasswordRequirementCheck {
  id: 'length' | 'uppercase' | 'lowercase' | 'number' | 'special';
  label: string;
  met: boolean;
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Empty' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  checks: PasswordRequirementCheck[];
  meetsMinimumPolicy: boolean;
}

const EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function validateEmail(email: string): string | null {
  const trimmed = normalizeEmail(email);
  if (!trimmed) {
    return 'Please enter your email address.';
  }
  if (trimmed.length > 254) {
    return 'Email address must be 254 characters or fewer.';
  }
  if (!EMAIL_REGEX.test(trimmed)) {
    return 'Please enter a valid email address (for example, name@company.com).';
  }
  return null;
}

export function validateFullName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) {
    return 'Please enter your full name.';
  }
  if (trimmed.length < 2) {
    return 'Full name must be at least 2 characters.';
  }
  if (trimmed.length > BLUEPRINT_LIMITS.DISPLAY_NAME_MAX) {
    return `Full name must be ${BLUEPRINT_LIMITS.DISPLAY_NAME_MAX} characters or fewer.`;
  }
  return null;
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  const hasLength = password.length >= 8;
  const hasUppercase = /[A-Z]/.test(password);
  const hasLowercase = /[a-z]/.test(password);
  const hasNumber = /\d/.test(password);
  const hasSpecial = /[^A-Za-z0-9]/.test(password);

  const checks: PasswordRequirementCheck[] = [
    { id: 'length', label: 'At least 8 characters', met: hasLength },
    { id: 'uppercase', label: 'One uppercase letter (A-Z)', met: hasUppercase },
    { id: 'lowercase', label: 'One lowercase letter (a-z)', met: hasLowercase },
    { id: 'number', label: 'One number (0-9)', met: hasNumber },
    { id: 'special', label: 'Special character (recommended)', met: hasSpecial },
  ];

  if (!password) {
    return {
      score: 0,
      label: 'Empty',
      checks,
      meetsMinimumPolicy: false,
    };
  }

  const meetsMinimumPolicy = hasLength && hasUppercase && hasLowercase && hasNumber;

  let score: 0 | 1 | 2 | 3 | 4 = 1;
  const coreMet = [hasLength, hasUppercase, hasLowercase, hasNumber].filter(Boolean).length;

  if (coreMet <= 2) {
    score = 1;
  } else if (coreMet === 3) {
    score = 2;
  } else if (meetsMinimumPolicy && (hasSpecial || password.length >= 12)) {
    score = 4;
  } else if (meetsMinimumPolicy) {
    score = 3;
  }

  const labelMap: Record<1 | 2 | 3 | 4, 'Weak' | 'Fair' | 'Good' | 'Strong'> = {
    1: 'Weak',
    2: 'Fair',
    3: 'Good',
    4: 'Strong',
  };

  return {
    score,
    label: labelMap[score],
    checks,
    meetsMinimumPolicy,
  };
}

export function validateSignupPassword(password: string): string | null {
  if (!password) {
    return 'Please create a password.';
  }
  if (password.length > 128) {
    return 'Password must be 128 characters or fewer.';
  }
  if (password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter.';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include at least one lowercase letter.';
  }
  if (!/\d/.test(password)) {
    return 'Password must include at least one number.';
  }
  return null;
}

export function validateLoginPassword(password: string): string | null {
  if (!password) {
    return 'Please enter your password.';
  }
  if (password.length > 128) {
    return 'Password exceeds maximum allowed length.';
  }
  return null;
}

export function validateConfirmPassword(password: string, confirmPassword: string): string | null {
  if (!confirmPassword) {
    return 'Please confirm your password.';
  }
  if (password !== confirmPassword) {
    return 'Passwords do not match. Please re-enter to confirm.';
  }
  return null;
}

export function validateReferralCodeOptional(code: string): string | null {
  const trimmed = code.trim().toUpperCase();
  if (!trimmed) return null;
  if (!BLUEPRINT_LIMITS.REFERRAL_CODE_REGEX.test(trimmed)) {
    return 'Referral codes must be 6 to 12 letters and numbers.';
  }
  return null;
}
