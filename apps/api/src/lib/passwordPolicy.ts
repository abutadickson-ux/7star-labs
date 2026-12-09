import type { StaffRole } from '../../../../packages/contracts/src/index.ts';
import { AppError } from './errors.ts';

const PRIVILEGED_ROLES = new Set<StaffRole>(['super_admin', 'venue_owner', 'manager']);

const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  'password1234',
  'p@ssw0rd',
  'p@ssword123',
  '12345678',
  '123456789',
  '1234567890',
  '123456789012',
  'qwerty123',
  'qwerty12345',
  'qwertyuiop',
  'admin123',
  'admin1234',
  'admin@123',
  'welcome123',
  'welcome@123',
  'letmein123',
  'changeme123',
  'iloveyou123',
  'nairobi123',
  'kenya123',
  'kenya2026',
  '7star123',
  '7starlabs',
  '7starlabs123',
  'tribe123',
  'thetribe123',
  'lounge123',
  'abc12345',
  '00000000',
  '11111111',
]);

export interface PasswordValidationResult {
  valid: boolean;
  issues: string[];
}

export function isPrivilegedRole(role: StaffRole): boolean {
  return PRIVILEGED_ROLES.has(role);
}

export function validateStrongPassword(
  password: string,
  context: { role: StaffRole; username?: string; tenantSlug?: string }
): PasswordValidationResult {
  const issues: string[] = [];
  const privileged = isPrivilegedRole(context.role);
  const minLen = privileged ? 12 : 10;

  if (password.length < minLen) {
    issues.push(
      privileged
        ? `Privileged accounts (${context.role}) require at least ${minLen} characters.`
        : `Staff passwords require at least ${minLen} characters.`
    );
  }
  if (password.length > 128) {
    issues.push('Password must be 128 characters or fewer.');
  }
  if (/^\s|\s$/.test(password)) {
    issues.push('Password must not begin or end with spaces.');
  }

  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^a-zA-Z0-9\s]/.test(password);
  const classCount = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;

  // Allow long 16+ char multi-word passphrases with >= 2 classes, otherwise require strict complexity
  const isStrongPassphrase = password.length >= 16 && classCount >= 2;
  if (!isStrongPassphrase) {
    if (privileged && classCount < 4) {
      issues.push(
        'Privileged passwords must include uppercase, lowercase, a number, and a symbol (or be a 16+ character passphrase).'
      );
    } else if (!privileged && classCount < 3) {
      issues.push('Password must include at least 3 of: uppercase, lowercase, number, and symbol.');
    }
  }

  const lower = password.toLowerCase().trim();
  const compact = lower.replace(/[\s._-]/g, '');
  if (COMMON_WEAK_PASSWORDS.has(lower) || COMMON_WEAK_PASSWORDS.has(compact)) {
    issues.push('This password is too common and appears on breached-password lists.');
  }
  if (/^(.)\1{5,}$/.test(password)) {
    issues.push('Password cannot consist of repeated characters.');
  }

  const uname = (context.username ?? '').trim().toLowerCase();
  if (uname.length >= 3 && (lower === uname || (uname.length >= 6 && lower.includes(uname)))) {
    issues.push('Password must not match or embed the staff username.');
  }
  const slug = (context.tenantSlug ?? '').trim().toLowerCase();
  if (slug.length >= 5 && lower.includes(slug)) {
    issues.push('Password must not contain the venue slug.');
  }

  return { valid: issues.length === 0, issues };
}

export function assertStrongPassword(
  password: string,
  context: { role: StaffRole; username?: string; tenantSlug?: string }
): void {
  const res = validateStrongPassword(password, context);
  if (!res.valid) {
    throw new AppError(400, 'WEAK_PASSWORD', res.issues[0] ?? 'Password does not meet security requirements.', {
      issues: res.issues,
    });
  }
}
