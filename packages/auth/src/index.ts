import {
  DomainError,
  type PrincipalId,
  type ProductSlug,
  type StaffRole,
  type StationType,
  type TenantId,
} from '@7star/contracts';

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

export function assertHqFounderAccess(session: AuthenticatedSession): void {
  if (!session.isFounderAdmin || session.role !== 'founder_super_admin') {
    throw new DomainError(403, 'HQ_FOUNDER_REQUIRED', 'This action is restricted to 7Star Labs HQ founder administration.');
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
    throw new DomainError(403, 'CROSS_TENANT_FORBIDDEN', 'Principal is not authorized for the requested tenant or product.');
  }
}
