'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { api, ApiError } from './api';
import { setStaffAccessToken } from './tokens';

export interface StaffUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: 'ADMIN' | 'MANAGER' | 'CASHIER' | 'WAITER' | 'KITCHEN';
}

interface LoginResponse {
  readonly accessToken?: string;
  readonly expiresIn?: number;
  readonly user?: StaffUser;
  readonly mfaRequired?: boolean;
  readonly challengeId?: string;
  readonly mfaEnrolmentRequired?: boolean;
}

interface StaffValue {
  readonly user: StaffUser | null;
  readonly ready: boolean;
  login(email: string, password: string, totp?: string): Promise<{ mfaRequired: boolean }>;
  logout(): Promise<void>;
  /** Step-up token for the action about to be performed. */
  stepUp(password: string, totp: string, purpose: string): Promise<string>;
  hasRole(...roles: StaffUser['role'][]): boolean;
}

const StaffContext = createContext<StaffValue | null>(null);

/**
 * Staff session.
 *
 * The access token stays in a module variable (`tokens.ts`) and never in storage;
 * the long-lived half is an HttpOnly cookie scoped to `/auth`. On a reload the app
 * calls `/auth/refresh` once, which is why a kitchen tablet that has been asleep
 * since lunch opens straight back onto its queue.
 *
 * A step-up token is minted where it is used, not stored: the API binds it to one
 * purpose and a short window, so caching it in React state across screens would be
 * both pointless and a liability.
 */
export function StaffProvider({ children }: { children: ReactNode }): ReactNode {
  const [user, setUser] = useState<StaffUser | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<{ accessToken: string; user: StaffUser }>('/auth/refresh', { method: 'POST' })
      .then((session) => {
        if (cancelled) return;
        setStaffAccessToken(session.accessToken);
        setUser(session.user);
      })
      .catch(() => {
        if (!cancelled) setStaffAccessToken(null);
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const login = useCallback(async (email: string, password: string, totp?: string) => {
    let response = await api<LoginResponse>('/auth/login', {
      method: 'POST',
      body: { email, password },
    });

    if (response.mfaRequired && response.challengeId) {
      if (!totp) return { mfaRequired: true };
      response = await api<LoginResponse>('/auth/mfa/verify', {
        method: 'POST',
        body: { challengeId: response.challengeId, code: totp },
      });
    }

    if (!response.accessToken || !response.user) {
      throw new ApiError(
        {
          type: 'about:blank',
          title: 'Sign-in failed',
          status: 401,
          code: 'MFA_CHALLENGE_INVALID',
        },
        401,
      );
    }
    setStaffAccessToken(response.accessToken);
    setUser(response.user);
    return { mfaRequired: false };
  }, []);

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      setStaffAccessToken(null);
      setUser(null);
    }
  }, []);

  const stepUp = useCallback(async (password: string, totp: string, purpose: string) => {
    const result = await api<{ stepUpToken: string }>('/auth/step-up', {
      method: 'POST',
      body: { password, totp, purpose },
    });
    return result.stepUpToken;
  }, []);

  const hasRole = useCallback(
    (...roles: StaffUser['role'][]) =>
      Boolean(user && (user.role === 'ADMIN' || roles.includes(user.role))),
    [user],
  );

  const value = useMemo<StaffValue>(
    () => ({ user, ready, login, logout, stepUp, hasRole }),
    [user, ready, login, logout, stepUp, hasRole],
  );

  return <StaffContext.Provider value={value}>{children}</StaffContext.Provider>;
}

export function useStaff(): StaffValue {
  const value = useContext(StaffContext);
  if (!value) throw new Error('useStaff must be used inside <StaffProvider>');
  return value;
}
