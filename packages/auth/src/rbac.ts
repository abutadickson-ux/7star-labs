import {
  DomainError,
  type PrincipalId,
  type ProductSlug,
  type StaffRole,
  type StationType,
  type TenantId,
} from '@7star/contracts';

export type Permission =
  | 'hq:overview'
  | 'hq:leads'
  | 'hq:provision'
  | 'hq:billing'
  | 'hq:vault'
  | 'hq:quotas'
  | 'tenant:integrations'
  | 'staff:manage'
  | 'catalog:manage'
  | 'orders:write'
  | 'payments:settle'
  | 'kds:operate'
  | 'reservations:manage'
  | 'inbox:read'
  | 'inbox:reply'
  | 'broadcasts:send'
  | 'audit:read';

const ALL_TENANT_OPS: readonly Permission[] = [
  'tenant:integrations',
  'staff:manage',
  'catalog:manage',
  'orders:write',
  'payments:settle',
  'kds:operate',
  'reservations:manage',
  'inbox:read',
  'inbox:reply',
  'broadcasts:send',
  'audit:read',
];

export const ROLE_PERMISSIONS: Readonly<Record<StaffRole, ReadonlySet<Permission>>> = {
  founder_super_admin: new Set<Permission>([
    'hq:overview',
    'hq:leads',
    'hq:provision',
    'hq:billing',
    'hq:vault',
    'hq:quotas',
    ...ALL_TENANT_OPS,
  ]),
  company_ops: new Set<Permission>(['hq:overview', 'hq:leads', 'audit:read']),
  venue_owner: new Set<Permission>(ALL_TENANT_OPS),
  manager: new Set<Permission>([
    'staff:manage',
    'catalog:manage',
    'orders:write',
    'payments:settle',
    'kds:operate',
    'reservations:manage',
    'inbox:read',
    'inbox:reply',
    'broadcasts:send',
    'audit:read',
  ]),
  cashier: new Set<Permission>(['orders:write', 'payments:settle', 'reservations:manage']),
  bartender: new Set<Permission>(['kds:operate']),
  kitchen: new Set<Permission>(['kds:operate']),
  dj: new Set<Permission>(['kds:operate']),
  host: new Set<Permission>(['reservations:manage', 'inbox:read']),
};

export interface AuthenticatedSession {
  readonly sessionId: string;
  readonly principalId: PrincipalId;
  readonly fullName: string;
  readonly role: StaffRole;
  readonly isFounderAdmin: boolean;
  readonly productSlug: ProductSlug | null;
  readonly tenantId: TenantId | null;
  readonly stationScope: StationType | null;
  readonly mfaVerified: boolean;
}

export function hasPermission(session: AuthenticatedSession, permission: Permission): boolean {
  return ROLE_PERMISSIONS[session.role]?.has(permission) ?? false;
}

export function assertPermission(session: AuthenticatedSession, permission: Permission): void {
  if (!hasPermission(session, permission)) {
    throw new DomainError(
      403,
      'INSUFFICIENT_PERMISSION',
      `Role '${session.role}' lacks required permission '${permission}'.`
    );
  }
}

export function assertHqFounderAccess(session: AuthenticatedSession): void {
  if (!session.isFounderAdmin || session.role !== 'founder_super_admin') {
    throw new DomainError(
      403,
      'HQ_FOUNDER_REQUIRED',
      'This action is restricted to 7Star Labs HQ founder administration.'
    );
  }
}

export function assertTenantScopedAccess(
  session: AuthenticatedSession,
  expectedProduct: ProductSlug,
  expectedTenantId: TenantId
): void {
  if (session.isFounderAdmin && session.role === 'founder_super_admin') {
    return;
  }
  if (session.productSlug !== expectedProduct || session.tenantId !== expectedTenantId) {
    throw new DomainError(
      403,
      'CROSS_TENANT_FORBIDDEN',
      'Principal is not authorized for the requested tenant or product.'
    );
  }
}
