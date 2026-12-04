/**
 * Staff roles. The API's RBAC matrix, the JWT `role` claim and the database
 * `Role` enum all use these exact strings — there is one vocabulary, not three.
 */
export const ROLES = ['ADMIN', 'CASHIER', 'WAITER', 'KITCHEN'] as const;

export type StaffRole = (typeof ROLES)[number];

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

/** Cast a database string (Prisma enum) into a role, failing loudly on drift. */
export function toStaffRole(value: string): StaffRole {
  if (!isStaffRole(value)) {
    throw new Error(`Unknown staff role in persistence layer: ${value}`);
  }
  return value;
}
