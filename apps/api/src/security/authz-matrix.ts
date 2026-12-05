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
  // ── floor: guest (step 4) ──────────────────────────────────────────────
  { method: 'GET', path: '/t/:token', access: 'public', roles: [], rateLimit: 'guest.bootstrap' },
  {
    method: 'POST',
    path: '/t/:token/activate',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.activate',
  },
  {
    method: 'POST',
    path: '/t/:token/seating-request',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.seating_request',
  },
  {
    method: 'GET',
    path: '/sessions/current',
    access: 'public',
    roles: [],
    rateLimit: 'guest.session_current',
  },

  // ── floor: staff console (step 4) ──────────────────────────────────────
  {
    method: 'GET',
    path: '/staff/tables',
    access: 'staff',
    roles: ['WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.floor',
  },
  {
    method: 'POST',
    path: '/staff/tables/:id/open',
    access: 'staff',
    roles: ['WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.session_open',
  },
  {
    method: 'POST',
    path: '/staff/tables/:id/activation-pin',
    access: 'staff',
    roles: ['WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.pin_issue',
  },
  {
    method: 'POST',
    path: '/staff/tables/:id/close',
    access: 'staff',
    roles: ['WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.session_close',
  },
  {
    method: 'GET',
    path: '/staff/seating-requests',
    access: 'staff',
    roles: ['WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.seating_list',
  },
  {
    method: 'POST',
    path: '/staff/seating-requests/:id/approve',
    access: 'staff',
    roles: ['WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.seating_approve',
  },
  {
    method: 'POST',
    path: '/staff/seating-requests/:id/decline',
    access: 'staff',
    roles: ['WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.seating_decline',
  },

  // ── floor: administration (step 4) ─────────────────────────────────────
  {
    method: 'GET',
    path: '/admin/tables',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.tables.list',
  },
  {
    method: 'POST',
    path: '/admin/tables',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'SETTINGS',
    rateLimit: 'admin.tables.create',
  },
  {
    method: 'PATCH',
    path: '/admin/tables/:id',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'SETTINGS',
    rateLimit: 'admin.tables.update',
  },
  {
    method: 'POST',
    path: '/admin/tables/:id/rotate-token',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'TOKEN_ROTATION',
    rateLimit: 'admin.tables.rotate',
  },
  {
    method: 'POST',
    path: '/admin/tables/:id/revoke-token',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'TOKEN_ROTATION',
    rateLimit: 'admin.tables.revoke',
  },

  // ── menu: guest (step 4) ───────────────────────────────────────────────
  { method: 'GET', path: '/t/:token/menu', access: 'public', roles: [], rateLimit: 'guest.menu' },
  {
    method: 'GET',
    path: '/t/:token/menu/items/:id',
    access: 'public',
    roles: [],
    rateLimit: 'guest.menu_item',
  },

  // ── menu: administration (step 4) ──────────────────────────────────────
  {
    method: 'GET',
    path: '/admin/menu/categories',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.menu.categories',
  },
  {
    method: 'POST',
    path: '/admin/menu/categories',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'MENU_WRITE',
    rateLimit: 'admin.menu.category_create',
  },
  {
    method: 'PATCH',
    path: '/admin/menu/categories/:id',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'MENU_WRITE',
    rateLimit: 'admin.menu.category_update',
  },
  {
    method: 'GET',
    path: '/admin/menu/items',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.menu.items',
  },
  {
    method: 'POST',
    path: '/admin/menu/items',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'MENU_WRITE',
    rateLimit: 'admin.menu.item_create',
  },
  {
    method: 'PATCH',
    path: '/admin/menu/items/availability',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'MENU_WRITE',
    rateLimit: 'admin.menu.availability',
  },
  {
    method: 'PATCH',
    path: '/admin/menu/items/:id',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'MENU_WRITE',
    rateLimit: 'admin.menu.item_update',
  },
  {
    method: 'POST',
    path: '/admin/menu/items/:id/add-ons',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'MENU_WRITE',
    rateLimit: 'admin.menu.item_add_on',
  },
  {
    method: 'GET',
    path: '/admin/menu/add-ons',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.menu.add_ons',
  },
  {
    method: 'POST',
    path: '/admin/menu/add-ons',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'MENU_WRITE',
    rateLimit: 'admin.menu.add_on_create',
  },
  {
    method: 'PATCH',
    path: '/admin/menu/add-ons/:id',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'MENU_WRITE',
    rateLimit: 'admin.menu.add_on_update',
  },

  // ── ordering: guest (step 4) ───────────────────────────────────────────
  {
    method: 'GET',
    path: '/orders/current',
    access: 'public',
    roles: [],
    rateLimit: 'guest.order_list',
  },
  {
    method: 'POST',
    path: '/orders',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.order_place',
  },
  { method: 'GET', path: '/orders/:id', access: 'public', roles: [], rateLimit: 'guest.order_get' },
  {
    method: 'POST',
    path: '/waiter-calls',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.waiter_call',
  },
  {
    method: 'GET',
    path: '/waiter-calls/current',
    access: 'public',
    roles: [],
    rateLimit: 'guest.waiter_call_list',
  },

  // ── ordering: kitchen and floor (step 4) ───────────────────────────────
  {
    method: 'GET',
    path: '/kitchen/queue',
    access: 'staff',
    roles: ['KITCHEN', 'WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'kitchen.queue',
  },
  {
    method: 'GET',
    path: '/staff/orders/:id',
    access: 'staff',
    roles: ['KITCHEN', 'WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.order_get',
  },
  {
    method: 'POST',
    path: '/staff/orders/:id/status',
    access: 'staff',
    roles: ['KITCHEN', 'WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.order_status',
  },
  {
    method: 'POST',
    path: '/staff/orders/:id/items/:itemId/status',
    access: 'staff',
    roles: ['KITCHEN', 'WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.order_item_status',
  },
  {
    method: 'POST',
    path: '/staff/orders/:id/eta',
    access: 'staff',
    roles: ['KITCHEN', 'ADMIN'],
    rateLimit: 'staff.order_eta',
  },
  {
    method: 'GET',
    path: '/staff/waiter-calls',
    access: 'staff',
    roles: ['KITCHEN', 'WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.waiter_calls',
  },
  {
    method: 'POST',
    path: '/staff/waiter-calls/:id/ack',
    access: 'staff',
    roles: ['KITCHEN', 'WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.waiter_call_ack',
  },
  {
    method: 'POST',
    path: '/staff/waiter-calls/:id/done',
    access: 'staff',
    roles: ['KITCHEN', 'WAITER', 'CASHIER', 'ADMIN'],
    rateLimit: 'staff.waiter_call_done',
  },

  // ── media and uploads (step 4) ─────────────────────────────────────────
  {
    method: 'POST',
    path: '/admin/uploads',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'MENU_WRITE',
    rateLimit: 'admin.upload',
  },
  { method: 'GET', path: '/media/:id', access: 'public', roles: [], rateLimit: 'media.get' },

  // ── bills and payments (step 5) ────────────────────────────────────────
  {
    method: 'GET',
    path: '/bills/current',
    access: 'public',
    roles: [],
    rateLimit: 'guest.bill_current',
  },
  {
    method: 'POST',
    path: '/bills/request',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.bill_request',
  },
  {
    method: 'GET',
    path: '/staff/bills/:id',
    access: 'staff',
    roles: ['CASHIER', 'ADMIN'],
    rateLimit: 'staff.bill_get',
  },
  {
    method: 'POST',
    path: '/staff/bills/:id/discount',
    access: 'staff',
    roles: ['CASHIER', 'ADMIN'],
    stepUp: 'DISCOUNT',
    rateLimit: 'staff.bill_discount',
  },
  {
    method: 'POST',
    path: '/staff/bills/:id/close',
    access: 'staff',
    roles: ['CASHIER', 'ADMIN'],
    rateLimit: 'staff.bill_close',
  },
  {
    method: 'GET',
    path: '/staff/tables/:id/bill',
    access: 'staff',
    roles: ['CASHIER', 'ADMIN'],
    rateLimit: 'staff.table_bill',
  },
  {
    method: 'POST',
    path: '/bills/coupon',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.bill_coupon',
  },
  {
    method: 'POST',
    path: '/staff/bills/:id/coupon',
    access: 'staff',
    roles: ['CASHIER', 'ADMIN'],
    stepUp: 'DISCOUNT',
    rateLimit: 'staff.bill_coupon',
  },
  {
    method: 'GET',
    path: '/admin/prizes/budget',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.prize_budget',
  },
  {
    method: 'POST',
    path: '/payments',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.payment_start',
  },
  {
    method: 'GET',
    path: '/payments/:id',
    access: 'public',
    roles: [],
    rateLimit: 'guest.payment_get',
  },
  {
    method: 'GET',
    path: '/payments/returns/:provider',
    access: 'public',
    roles: [],
    rateLimit: 'guest.payment_return',
  },
  {
    method: 'POST',
    path: '/payments/webhooks/:provider',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.payment_webhook',
  },
  {
    method: 'POST',
    path: '/staff/payments/:id/cash-confirm',
    access: 'staff',
    roles: ['CASHIER', 'ADMIN'],
    stepUp: 'CASH_CONFIRM',
    rateLimit: 'staff.cash_confirm',
  },

  // ── step 5b: refunds, e-bill, reconciliation, reviews ──────────────────
  {
    method: 'POST',
    path: '/staff/payments/:id/refund',
    access: 'staff',
    roles: ['CASHIER', 'ADMIN'],
    stepUp: 'REFUND',
    rateLimit: 'staff.payment_refund',
  },
  {
    method: 'POST',
    path: '/staff/payments/:id/void',
    access: 'staff',
    roles: ['CASHIER', 'ADMIN'],
    stepUp: 'REFUND',
    rateLimit: 'staff.payment_void',
  },
  {
    method: 'GET',
    path: '/staff/payments/:id/refunds',
    access: 'staff',
    roles: ['CASHIER', 'ADMIN'],
    rateLimit: 'staff.payment_refunds',
  },
  {
    method: 'POST',
    path: '/bills/email',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.bill_email',
  },
  {
    method: 'GET',
    path: '/admin/bill-emails',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.bill_emails',
  },
  {
    method: 'POST',
    path: '/admin/bill-emails/:id/resend',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.bill_email_resend',
  },
  {
    method: 'POST',
    path: '/admin/reconciliation/run',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.reconciliation_run',
  },
  {
    method: 'GET',
    path: '/admin/reconciliation/runs',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.reconciliation_runs',
  },
  {
    method: 'POST',
    path: '/reviews',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.review_submit',
  },
  {
    method: 'GET',
    path: '/reviews/mine',
    access: 'public',
    roles: [],
    rateLimit: 'guest.review_mine',
  },
  {
    method: 'GET',
    path: '/reviews/:id',
    access: 'public',
    roles: [],
    rateLimit: 'guest.review_get',
  },
  {
    method: 'GET',
    path: '/menu/items/:id/reviews',
    access: 'public',
    roles: [],
    rateLimit: 'guest.menu_reviews',
  },
  {
    method: 'GET',
    path: '/staff/reviews',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'staff.reviews_queue',
  },
  {
    method: 'POST',
    path: '/staff/reviews/:id/moderate',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'staff.review_moderate',
  },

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

  // ── step 6: games (guest) ──────────────────────────────────────────────
  { method: 'GET', path: '/games', access: 'public', roles: [], rateLimit: 'guest.games_lobby' },
  {
    method: 'GET',
    path: '/games/leaderboard',
    access: 'public',
    roles: [],
    rateLimit: 'guest.games_leaderboard',
  },
  {
    method: 'GET',
    path: '/games/rooms',
    access: 'public',
    roles: [],
    rateLimit: 'guest.games_rooms',
  },
  {
    method: 'POST',
    path: '/games/rooms',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.game_create',
  },
  {
    method: 'GET',
    path: '/games/rooms/:code',
    access: 'public',
    roles: [],
    rateLimit: 'guest.game_room',
  },
  {
    method: 'POST',
    path: '/games/rooms/:code/join',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.game_join',
  },
  {
    method: 'POST',
    path: '/games/moves',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.game_move',
  },
  {
    method: 'POST',
    path: '/games/rooms/:code/reactions',
    access: 'public',
    roles: [],
    skipCsrf: true,
    rateLimit: 'guest.game_reaction',
  },

  // ── step 6: games (admin) ──────────────────────────────────────────────
  {
    method: 'GET',
    path: '/admin/games',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.games_list',
  },
  {
    method: 'POST',
    path: '/admin/games/:code/toggle',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.games_toggle',
  },

  // ── step 6: analytics (admin) ──────────────────────────────────────────
  {
    method: 'GET',
    path: '/admin/analytics/summary',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.analytics_summary',
  },
  {
    method: 'GET',
    path: '/admin/analytics/timeseries',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.analytics_timeseries',
  },
  {
    method: 'GET',
    path: '/admin/analytics/top-items',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.analytics_top_items',
  },
  {
    method: 'GET',
    path: '/admin/analytics/peak-hours',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.analytics_peak_hours',
  },
  {
    method: 'GET',
    path: '/admin/analytics/payment-methods',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.analytics_payment_methods',
  },
  {
    method: 'GET',
    path: '/admin/analytics/table-turnover',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.analytics_turnover',
  },
  {
    method: 'GET',
    path: '/admin/analytics/ratings',
    access: 'staff',
    roles: ['ADMIN'],
    rateLimit: 'admin.analytics_ratings',
  },
  {
    method: 'GET',
    path: '/admin/analytics/export',
    access: 'staff',
    roles: ['ADMIN'],
    stepUp: 'ANALYTICS_EXPORT',
    rateLimit: 'admin.analytics_export',
  },
];

export function findRule(method: string, path: string): RouteRule | undefined {
  return AUTHORIZATION_MATRIX.find(
    (rule) => rule.method === method.toUpperCase() && rule.path === path,
  );
}
