'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { api, ApiError, describeError } from './api';
import { readGuestToken, saveGuestToken, clearGuestToken } from './tokens';

export interface TableBootstrap {
  readonly restaurant: {
    readonly nameEn: string;
    readonly nameBn: string;
    readonly currency: 'BDT';
  };
  readonly table: { readonly number: number; readonly label: string | null };
  readonly session: { readonly active: boolean; readonly requiresPin: boolean };
  readonly acceptanceMode: 'STAFF_OPEN' | 'GUEST_PIN';
}

export interface GuestSession {
  readonly sessionId: string;
  readonly table: { readonly id: string; readonly number: number; readonly label: string | null };
  readonly startedAt: string;
  readonly expiresAt: string;
  readonly status: string;
}

interface GuestValue {
  readonly tableToken: string;
  readonly bootstrap: TableBootstrap | null;
  readonly session: GuestSession | null;
  readonly sessionToken: string | null;
  readonly loading: boolean;
  readonly error: { code: string; message: string } | null;
  activate(pin: string): Promise<void>;
  requestSeating(): Promise<{ status: 'requested' | 'pending' }>;
  refreshBootstrap(): Promise<void>;
  signOut(): void;
}

const GuestContext = createContext<GuestValue | null>(null);

const DEVICE_COOKIE = 'qrdining_device';

/**
 * A random, non-secret device identifier.
 *
 * The games service refuses to pay a prize when every player in a room shares one
 * device fingerprint, so the value must survive a reload and be shared by two tabs
 * of the same browser — a cookie is the honest place for it. It identifies a
 * browser, not a person, and carries no credential.
 */
export function deviceFingerprint(): string {
  const match = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${DEVICE_COOKIE}=`));
  if (match) return decodeURIComponent(match.slice(DEVICE_COOKIE.length + 1));

  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const value = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  document.cookie = `${DEVICE_COOKIE}=${value}; Path=/; Max-Age=31536000; SameSite=Lax`;
  return value;
}

/**
 * Holds the guest's visit.
 *
 * The URL is cleaned on the very first render: a session token that arrived as
 * `?st=` is moved into `sessionStorage` and rewritten out of the address bar with
 * `history.replaceState`, so it never reaches a bookmark, a screenshot, a shared
 * link or a `Referer` (the document also sends none — see `layout.tsx`).
 */
export function GuestProvider({
  tableToken,
  children,
}: {
  tableToken: string;
  children: ReactNode;
}) {
  const [bootstrap, setBootstrap] = useState<TableBootstrap | null>(null);
  const [session, setSession] = useState<GuestSession | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const stripped = useRef(false);

  useEffect(() => {
    if (stripped.current) return;
    stripped.current = true;
    const url = new URL(window.location.href);
    const fromUrl = url.searchParams.get('st');
    if (fromUrl) {
      saveGuestToken(tableToken, fromUrl);
      url.searchParams.delete('st');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    const stored = fromUrl ?? readGuestToken(tableToken);
    if (stored) setSessionToken(stored);
  }, [tableToken]);

  const refreshBootstrap = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<TableBootstrap>(`/t/${encodeURIComponent(tableToken)}`);
      setBootstrap(data);
      setError(null);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, [tableToken]);

  useEffect(() => {
    void refreshBootstrap();
  }, [refreshBootstrap]);

  // A stored token is only useful if it still resolves to a live visit.
  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    api<GuestSession>('/sessions/current', { sessionToken })
      .then((current) => {
        if (!cancelled) setSession(current);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        if (caught instanceof ApiError && (caught.status === 401 || caught.status === 404)) {
          clearGuestToken(tableToken);
          setSessionToken(null);
          setSession(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionToken, tableToken]);

  const activate = useCallback(
    async (pin: string) => {
      const result = await api<{ sessionToken: string; session: GuestSession }>(
        `/t/${encodeURIComponent(tableToken)}/activate`,
        { method: 'POST', body: { pin, deviceFingerprint: deviceFingerprint() } },
      );
      saveGuestToken(tableToken, result.sessionToken);
      setSessionToken(result.sessionToken);
      setSession(result.session);
      await refreshBootstrap();
    },
    [tableToken, refreshBootstrap],
  );

  const requestSeating = useCallback(async () => {
    await api(`/t/${encodeURIComponent(tableToken)}/seating-request`, {
      method: 'POST',
      body: { deviceFingerprint: deviceFingerprint() },
    });
    return { status: 'requested' as const };
  }, [tableToken]);

  const signOut = useCallback(() => {
    clearGuestToken(tableToken);
    setSessionToken(null);
    setSession(null);
  }, [tableToken]);

  const value = useMemo<GuestValue>(
    () => ({
      tableToken,
      bootstrap,
      session,
      sessionToken,
      loading,
      error,
      activate,
      requestSeating,
      refreshBootstrap,
      signOut,
    }),
    [
      tableToken,
      bootstrap,
      session,
      sessionToken,
      loading,
      error,
      activate,
      requestSeating,
      refreshBootstrap,
      signOut,
    ],
  );

  return <GuestContext.Provider value={value}>{children}</GuestContext.Provider>;
}

export function useGuest(): GuestValue {
  const value = useContext(GuestContext);
  if (!value) throw new Error('useGuest must be used inside <GuestProvider>');
  return value;
}
