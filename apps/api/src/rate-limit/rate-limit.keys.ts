import { RateLimitScope } from './rate-limit.types';

export interface RateLimitIdentity {
  readonly ip: string | null;
  readonly userId?: string | null;
  /** Account identifier: user id when known, otherwise the submitted email. */
  readonly account?: string | null;
  /** Refresh-token session identifier (already a hash). */
  readonly sessionKey?: string | null;
  /** Guest table session (already the session token's hash). */
  readonly tableSessionKey?: string | null;
  readonly deviceId?: string | null;
  readonly tableId?: string | null;
}

const UNKNOWN = 'unknown';

function component(value: string | null | undefined): string {
  return value && value.length > 0 ? value : UNKNOWN;
}

/**
 * Build the raw counter key for a scope.
 *
 * Composite scopes are the point of D-11: `account_ip` means one account's
 * failures cannot consume a colleague's budget, even though both arrive from the
 * venue's single NAT address.
 */
export function resolveRateLimitKey(scope: RateLimitScope, identity: RateLimitIdentity): string {
  const ip = component(identity.ip);
  switch (scope) {
    case 'ip':
      return `ip:${ip}`;
    case 'account':
      return `account:${component(identity.account ?? identity.userId)}`;
    case 'account_ip':
      return `account_ip:${component(identity.account ?? identity.userId)}|${ip}`;
    case 'session_ip':
      return `session_ip:${component(identity.sessionKey)}|${ip}`;
    case 'session':
      return `session:${component(identity.sessionKey)}`;
    case 'user':
      return `user:${component(identity.userId)}`;
    case 'table':
      return `table:${component(identity.tableId)}`;
    case 'table_session':
      // A guest has no refresh cookie, so per-session budgeting has to key on the
      // table session itself — the one credential every guest request carries.
      return `table_session:${component(identity.tableSessionKey)}`;
    case 'device_table':
      // Venue traffic is keyed by device + table so one tablet cannot exhaust a
      // table's budget for the next guest, and one address is never the unit.
      return `device_table:${component(identity.deviceId)}|${component(identity.tableId)}`;
    default: {
      const exhaustive: never = scope;
      throw new Error(`Unhandled rate-limit scope: ${String(exhaustive)}`);
    }
  }
}
