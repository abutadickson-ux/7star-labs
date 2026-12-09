import { DomainError, type StaffRole } from '@7star/contracts';

const BREACHED_ROOTS = [
  'password',
  '123456',
  '123456789',
  'qwerty',
  'letmein',
  'welcome',
  'admin123',
  'iloveyou',
  'changeme',
  'nairobi123',
  'kenya123',
];

const PRIVILEGED_ROLES = new Set<StaffRole>([
  'founder_super_admin',
  'company_ops',
  'venue_owner',
  'manager',
]);

export function assertStrongPassword(
  password: string,
  context: {
    role: StaffRole;
    username?: string;
    email?: string;
    tenantSlug?: string;
  }
): void {
  const privileged = PRIVILEGED_ROLES.has(context.role);
  const minLength = privileged ? 12 : 10;

  if (password.length < minLength) {
    throw new DomainError(
      422,
      'WEAK_PASSWORD_LENGTH',
      `Password must be at least ${minLength} characters for role '${context.role}'.`
    );
  }
  if (password.length > 128) {
    throw new DomainError(422, 'PASSWORD_TOO_LONG', 'Password cannot exceed 128 characters.');
  }

  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9\s]/.test(password);

  if (privileged && (!hasLower || !hasUpper || !hasDigit || !hasSymbol)) {
    throw new DomainError(
      422,
      'WEAK_PASSWORD_COMPLEXITY',
      'Privileged role passwords must include uppercase, lowercase, number, and symbol characters.'
    );
  }

  const classesCount = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
  if (!privileged && classesCount < 3) {
    throw new DomainError(
      422,
      'WEAK_PASSWORD_COMPLEXITY',
      'Staff passwords must contain at least 3 character classes (uppercase, lowercase, number, symbol).'
    );
  }

  const lower = password.toLowerCase();
  for (const root of BREACHED_ROOTS) {
    if (lower.includes(root)) {
      throw new DomainError(422, 'BREACHED_PASSWORD_PATTERN', 'Password contains a commonly breached pattern.');
    }
  }

  const identityTokens = [
    context.username,
    context.tenantSlug,
    context.email ? context.email.split('@')[0] : undefined,
  ]
    .filter((v): v is string => Boolean(v && v.trim().length >= 3))
    .map((v) => v.trim().toLowerCase());

  for (const tok of identityTokens) {
    if (lower.includes(tok)) {
      throw new DomainError(
        422,
        'PASSWORD_CONTAINS_IDENTITY',
        'Password must not contain your username, email prefix, or tenant slug.'
      );
    }
  }
}
