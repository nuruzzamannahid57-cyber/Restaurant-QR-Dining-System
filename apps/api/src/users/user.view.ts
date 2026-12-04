import { StaffRole } from '@qrdining/shared';
import { UserRow } from '../database/db.types';

/** The staff account as the API exposes it — never the password hash or TOTP seed. */
export interface StaffUserView {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly phone: string | null;
  readonly role: StaffRole;
  readonly isActive: boolean;
  readonly mfaEnabled: boolean;
  readonly mfaRequired: boolean;
  readonly mfaGraceEndsAt: string | null;
  readonly lastLoginAt: string | null;
  readonly createdAt: string;
}

export function toStaffUserView(row: UserRow): StaffUserView {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    phone: row.phone,
    role: row.role,
    isActive: row.isActive,
    mfaEnabled: row.mfaEnabled,
    mfaRequired: row.mfaRequired,
    mfaGraceEndsAt: row.mfaGraceEndsAt ? row.mfaGraceEndsAt.toISOString() : null,
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}
