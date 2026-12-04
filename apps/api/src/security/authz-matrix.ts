import { StaffRole } from '@qrdining/shared';
import { StepUpPurpose } from '../auth/token.service';

/**
 * The authorization matrix (D-19).
 *
 * Every route the API exposes is listed here with the roles that may call it.
 * `test/rbac.e2e-spec.ts` reflects over the controllers that are actually
 * registered in the module graph and fails the build if a route is missing from
 * this table, or if the table and the decorators disagree — a new endpoint cannot
 * ship without someone writing down who may reach it.
 *
 * `access` is deliberately explicit: `public` means "no session at all".
 */
export interface RouteRule {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly path: string;
  readonly access: 'public' | 'staff';
  /** Roles allowed. Empty means "any authenticated staff member". */
  readonly roles: readonly StaffRole[];
  /** Step-up purpose required in `X-Step-Up-Token`. */
  readonly stepUp?: StepUpPurpose;
  /** Exempt from the CSRF double-submit check (no session to protect). */
  readonly skipCsrf?: boolean;
  /** True when the route accepts a short-lived MFA challenge token. */
  readonly allowChallenge?: boolean;
  readonly rateLimit: string;
}

export const AUTHORIZATION_MATRIX: readonly RouteRule[] = [
  // ── health ─────────────────────────────────────────────────────────────
  { method: 'GET', path: '/health/live', access: 'public', roles: [], rateLimit: 'none' },
  { method: 'GET', path: '/health/ready', access: 'public', roles: [], rateLimit: 'none' },

  // ── authentication ─────────────────────────────────────────────────────
  {
    method: 'POST',
    path: '/auth/login',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'auth.login',
  },
  {
    method: 'POST',
    path: '/auth/mfa/verify',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'auth.mfa_verify',
  },
  {
    method: 'POST',
    path: '/auth/mfa/enroll',
    access: 'staff',
    roles: [],
    skipCsrf: true,
    allowChallenge: true,
    rateLimit: 'auth.mfa_enroll',
  },
  {
    method: 'POST',
    path: '/auth/mfa/confirm',
    access: 'staff',
    roles: [],
    skipCsrf: true,
    allowChallenge: true,
    rateLimit: 'auth.mfa_confirm',
  },
  {
    method: 'POST',
    path: '/auth/step-up',
    access: 'staff',
    roles: [],
    rateLimit: 'auth.step_up',
  },
  {
    method: 'POST',
    path: '/auth/refresh',
    access: 'public',
    roles: [],
    rateLimit: 'auth.refresh',
  },
  {
    method: 'POST',
    path: '/auth/logout',
    access: 'public',
    roles: [],
    rateLimit: 'auth.logout',
  },
  {
    method: 'GET',
    path: '/auth/sessions',
    access: 'staff',
    roles: [],
    rateLimit: 'auth.sessions.list',
  },
  {
    method: 'DELETE',
    path: '/auth/sessions',
    access: 'staff',
    roles: [],
    rateLimit: 'auth.sessions.revoke_all',
  },
  {
    method: 'DELETE',
    path: '/auth/sessions/:id',
    access: 'staff',
    roles: [],
    rateLimit: 'auth.sessions.revoke',
  },
  { method: 'GET', path: '/auth/me', access: 'staff', roles: [], rateLimit: 'none' },
  {
    method: 'POST',
    path: '/auth/password',
    access: 'staff',
    roles: [],
    rateLimit: 'auth.password',
  },

  // ── staff administration ───────────────────────────────────────────────
  {
    method: 'GET',
    path: '/admin/users',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.users.list',
  },
  {
    method: 'POST',
    path: '/admin/users',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'USER_MANAGEMENT',
    rateLimit: 'admin.users.create',
  },
  {
    method: 'GET',
    path: '/admin/users/:id',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.users.get',
  },
  {
    method: 'PATCH',
    path: '/admin/users/:id',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'USER_MANAGEMENT',
    rateLimit: 'admin.users.update',
  },
  {
    method: 'POST',
    path: '/admin/users/:id/mfa/reset',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'USER_MANAGEMENT',
    rateLimit: 'admin.users.mfa_reset',
  },
  {
    method: 'POST',
    path: '/admin/users/:id/password-reset',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'USER_MANAGEMENT',
    rateLimit: 'admin.users.password_reset',
  },
  {
    method: 'POST',
    path: '/admin/users/:id/unlock',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'USER_MANAGEMENT',
    rateLimit: 'admin.users.unlock',
  },
  {
    method: 'GET',
    path: '/admin/users/:id/sessions',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.users.sessions',
  },

  // ── settings ───────────────────────────────────────────────────────────
  {
    method: 'GET',
    path: '/admin/settings',
    access: 'staff',
    roles: ['ADMIN', 'CASHIER'],
    rateLimit: 'admin.settings.read',
  },
  {
    method: 'PATCH',
    path: '/admin/settings',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'SETTINGS',
    rateLimit: 'admin.settings.update',
  },

  // ── audit trail ────────────────────────────────────────────────────────
  {
    method: 'GET',
    path: '/admin/audit',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.audit.list',
  },
  {
    method: 'GET',
    path: '/admin/audit/verify',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.audit.verify',
  },
];

export function findRule(method: string, path: string): RouteRule | undefined {
  return AUTHORIZATION_MATRIX.find(
    (rule) => rule.method === method.toUpperCase() && rule.path === path,
  );
}
