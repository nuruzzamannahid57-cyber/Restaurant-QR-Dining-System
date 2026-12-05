'use client';

/**
 * Where tokens live on the client — and where they must never live.
 *
 *  * The **guest session token** is kept in `sessionStorage`, scoped per table
 *    token. `sessionStorage` dies with the tab, is not shared across tabs, and is
 *    not the `localStorage` bucket every XSS payload greps first. It is also
 *    stripped from the address bar as soon as the app has read it (see
 *    `session.ts`), so it never appears in a screenshot, a referrer or a chat
 *    message.
 *  * The **staff access token** is a module variable: it exists in memory only,
 *    for the life of the page. Refreshing is the cookie's job (`__Host-` cookie,
 *    HttpOnly, SameSite=Strict), so a reload silently re-authenticates and an XSS
 *    payload finds no long-lived bearer token to steal.
 *  * The **CSRF token** is read from the double-submit cookie the API sets; it is
 *    not secret — its whole purpose is to be readable by the page and echoed in a
 *    header.
 */

const GUEST_KEY_PREFIX = 'qrdining.guest.';

let staffAccessToken: string | null = null;

export function setStaffAccessToken(token: string | null): void {
  staffAccessToken = token;
}

export function getStaffAccessToken(): string | null {
  return staffAccessToken;
}

export function saveGuestToken(tableToken: string, sessionToken: string): void {
  try {
    sessionStorage.setItem(`${GUEST_KEY_PREFIX}${tableToken}`, sessionToken);
  } catch {
    // Private mode with storage disabled: the caller keeps the token in memory.
  }
}

export function readGuestToken(tableToken: string): string | null {
  try {
    return sessionStorage.getItem(`${GUEST_KEY_PREFIX}${tableToken}`);
  } catch {
    return null;
  }
}

export function clearGuestToken(tableToken: string): void {
  try {
    sessionStorage.removeItem(`${GUEST_KEY_PREFIX}${tableToken}`);
  } catch {
    // ignore
  }
}

export function csrfTokenFromCookies(cookieHeader: string): string | null {
  for (const part of cookieHeader.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === 'csrf') return decodeURIComponent(rest.join('='));
  }
  return null;
}

export function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  return csrfTokenFromCookies(document.cookie);
}
