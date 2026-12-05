'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { LanguageSwitcher } from '@/components/shared';
import { describeError } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { useStaff } from '@/lib/staff';

/**
 * Staff sign-in: password, then TOTP if the account is enrolled.
 *
 * The form never says whether an email exists — the API's own error is shown as a
 * single "check your details" line, so this page cannot be used to enumerate staff.
 */
export default function StaffLoginPage(): ReactNode {
  const { t, locale } = useI18n();
  const router = useRouter();
  const { login } = useStaff();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needsMfa, setNeedsMfa] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await login(email.trim(), password, totp.trim() || undefined);
      if (result.mfaRequired) {
        setNeedsMfa(true);
      } else {
        router.replace('/staff/kitchen');
      }
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="shell" id="main" style={{ maxWidth: '26rem' }}>
      <header className="topbar">
        <span className="topbar__brand">{t('app.name')}</span>
        <LanguageSwitcher />
      </header>

      <form className="card" onSubmit={submit}>
        <h1>{t('staff.login')}</h1>

        <label className="field">
          <span>{t('staff.email')}</span>
          <input
            className="input"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>

        <label className="field">
          <span>{t('staff.password')}</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>

        {(needsMfa || totp.length > 0) && (
          <label className="field">
            <span>{t('staff.totp')}</span>
            <input
              className="input"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={totp}
              onChange={(event) => setTotp(event.target.value.replace(/\s/g, ''))}
            />
          </label>
        )}

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        <button type="submit" className="btn btn--primary btn--block" disabled={busy}>
          {busy ? t('common.loading') : t('staff.signIn')}
        </button>

        {!needsMfa && (
          <button
            type="button"
            className="btn btn--ghost btn--block"
            style={{ marginTop: '0.5rem' }}
            onClick={() => setNeedsMfa(true)}
          >
            {locale === 'bn' ? 'অথেন্টিকেটর কোড দিন' : 'Use an authenticator code'}
          </button>
        )}
      </form>
    </main>
  );
}
