import request from 'supertest';
import {
  cookieValue,
  createStaff,
  createTestApp,
  currentTotpFor,
  login,
  stepUp,
  TestContext,
} from './support/test-app';
import { REFRESH_COOKIE_INSECURE, CSRF_COOKIE } from '../src/auth/auth.constants';
import { MfaService } from '../src/auth/mfa.service';

/**
 * Session lifecycle: rotating refresh with reuse detection, CSRF, logout,
 * password change, step-up and recovery codes (D-09, D-10).
 */
describe('sessions and step-up', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestApp();
  });

  afterEach(async () => {
    await ctx?.close();
  });

  const refreshWith = (cookies: string[], csrf?: string) => {
    const call = request(ctx.server).post('/auth/refresh').set('Cookie', cookies);
    return csrf ? call.set('X-CSRF-Token', csrf) : call;
  };

  it('SESSION-01 rotates the refresh token and keeps the family', async () => {
    const user = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    const session = await login(ctx, user);
    const firstRefresh = cookieValue(session.cookies, REFRESH_COOKIE_INSECURE) as string;
    expect(firstRefresh).toBeTruthy();

    const rotated = await refreshWith(session.cookies, session.csrfToken).expect(200);
    const secondRefresh = cookieValue(
      (rotated.headers['set-cookie'] as unknown as string[]) ?? [],
      REFRESH_COOKIE_INSECURE,
    ) as string;
    expect(secondRefresh).toBeTruthy();
    expect(secondRefresh).not.toBe(firstRefresh);
    expect(rotated.body.accessToken).toBeTruthy();

    // The new token works.
    await refreshWith(
      (rotated.headers['set-cookie'] as unknown as string[]) ?? [],
      rotated.body.csrfToken as string,
    ).expect(200);
  });

  it('SESSION-02 detects refresh-token reuse and revokes the whole family', async () => {
    const user = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    const session = await login(ctx, user);
    const original = cookieValue(session.cookies, REFRESH_COOKIE_INSECURE) as string;

    const rotated = await refreshWith(session.cookies, session.csrfToken).expect(200);
    const rotatedCookies = (rotated.headers['set-cookie'] as unknown as string[]) ?? [];

    // Replaying the old token is the theft signal (CSRF cookie/header still match).
    const reuse = await refreshWith(
      [`${REFRESH_COOKIE_INSECURE}=${original}`, `${CSRF_COOKIE}=${session.csrfToken}`],
      session.csrfToken,
    );
    expect(reuse.status).toBe(401);
    expect(reuse.body.code).toBe('REFRESH_REUSE_DETECTED');

    // …and the legitimate successor is dead too: the family was revoked.
    const afterRevoke = await request(ctx.server)
      .post('/auth/refresh')
      .set('Cookie', rotatedCookies)
      .set('X-CSRF-Token', rotated.body.csrfToken as string);
    expect(afterRevoke.status).toBe(401);
  });

  it('SESSION-03 requires the CSRF double-submit header on refresh', async () => {
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const session = await login(ctx, user);

    const missing = await refreshWith(session.cookies);
    expect(missing.status).toBe(403);
    expect(missing.body.code).toBe('CSRF_TOKEN_INVALID');

    const wrong = await refreshWith(session.cookies, 'not-the-cookie-value-1234');
    expect(wrong.status).toBe(403);

    const csrfCookie = cookieValue(session.cookies, CSRF_COOKIE);
    expect(csrfCookie).toBe(session.csrfToken);

    const ok = await refreshWith(session.cookies, session.csrfToken);
    expect(ok.status).toBe(200);
  });

  it('SESSION-04 refuses to refresh without a cookie', async () => {
    const response = await request(ctx.server)
      .post('/auth/refresh')
      .set('Cookie', [`${CSRF_COOKIE}=aaaaaaaaaaaaaaaaaaaaaaaa`])
      .set('X-CSRF-Token', 'aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('REFRESH_TOKEN_INVALID');
  });

  it('SESSION-05 revokes every session when the password changes', async () => {
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const session = await login(ctx, user);

    await request(ctx.server)
      .post('/auth/password')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken)
      .send({ currentPassword: user.password, newPassword: 'a-brand-new-passphrase-42' })
      .expect(204);

    const refreshAttempt = await refreshWith(session.cookies, session.csrfToken);
    expect(refreshAttempt.status).toBe(401);

    // The old access token is dead too, because it predates the password epoch.
    const me = await request(ctx.server)
      .get('/auth/me')
      .set('Authorization', `Bearer ${session.accessToken}`);
    expect(me.status).toBe(401);
  });

  it('SESSION-06 rejects a weak or breached new password with a policy error', async () => {
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const session = await login(ctx, user);

    const tooShort = await request(ctx.server)
      .post('/auth/password')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken)
      .send({ currentPassword: user.password, newPassword: 'short' });
    expect(tooShort.status).toBe(422);
    expect(tooShort.body.code).toBe('VALIDATION_FAILED');

    // A password that contains the account's own email is refused by policy.
    const containsEmail = await request(ctx.server)
      .post('/auth/password')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken)
      .send({
        currentPassword: user.password,
        newPassword: `${user.email.split('@')[0]}-long-enough-99`,
      });
    expect(containsEmail.status).toBe(422);
    expect(containsEmail.body.code).toBe('PASSWORD_POLICY_VIOLATION');
  });

  it('SESSION-07 logout revokes the family and clears the cookies', async () => {
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const session = await login(ctx, user);

    const logout = await request(ctx.server)
      .post('/auth/logout')
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken);
    expect(logout.status).toBe(204);
    const cleared = (logout.headers['set-cookie'] as unknown as string[]) ?? [];
    expect(cleared.join(';')).toContain(`${REFRESH_COOKIE_INSECURE}=`);

    const refreshAttempt = await request(ctx.server)
      .post('/auth/refresh')
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken);
    expect(refreshAttempt.status).toBe(401);
  });

  it('SESSION-08 issues a single-purpose step-up token and ties it to the user', async () => {
    const cashier = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    const other = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    const session = await login(ctx, cashier);

    const token = await stepUp(ctx, cashier, session, 'SETTINGS');
    expect(token).toBeTruthy();

    // Wrong purpose is refused on use.
    const wrongPurpose = await request(ctx.server)
      .patch('/admin/settings')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken)
      .set('X-Step-Up-Token', await stepUp(ctx, cashier, session, 'REFUND'))
      .send({ pinTtlMinutes: 20 });
    expect(wrongPurpose.status).toBe(403);
    expect(wrongPurpose.body.code).toBe('STEP_UP_INVALID');

    // A step-up token minted for one user cannot be used by another.
    const otherSession = await login(ctx, other, { ip: '198.51.100.8' });
    const crossUser = await request(ctx.server)
      .patch('/admin/settings')
      .set('Authorization', `Bearer ${otherSession.accessToken}`)
      .set('Cookie', otherSession.cookies)
      .set('X-CSRF-Token', otherSession.csrfToken)
      .set('X-Step-Up-Token', token)
      .send({ pinTtlMinutes: 20 });
    expect(crossUser.status).toBe(403);
    expect(crossUser.body.code).toBe('STEP_UP_INVALID');
  });

  it('SESSION-09 requires a step-up token for a sensitive action', async () => {
    const admin = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    const session = await login(ctx, admin);

    const without = await request(ctx.server)
      .patch('/admin/settings')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken)
      .send({ pinTtlMinutes: 20 });
    expect(without.status).toBe(403);
    expect(without.body.code).toBe('STEP_UP_REQUIRED');

    const withToken = await request(ctx.server)
      .patch('/admin/settings')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken)
      .set('X-Step-Up-Token', await stepUp(ctx, admin, session, 'SETTINGS'))
      .send({ pinTtlMinutes: 20 });
    expect(withToken.status).toBe(200);
    expect(withToken.body.pinTtlMinutes).toBe(20);
  });

  it('SESSION-10 accepts a recovery code exactly once', async () => {
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const codes = await ctx.app.get(MfaService).issueRecoveryCodes(user.id);
    const recoveryCode = codes[0] as string;

    const first = await request(ctx.server)
      .post('/auth/login')
      .set('X-Forwarded-For', '198.51.100.21')
      .send({ email: user.email, password: user.password })
      .expect(202);
    const verified = await request(ctx.server)
      .post('/auth/mfa/verify')
      .set('X-Forwarded-For', '198.51.100.21')
      .send({ challengeId: first.body.challengeId, code: recoveryCode })
      .expect(200);
    expect(verified.body.accessToken).toBeTruthy();

    const second = await request(ctx.server)
      .post('/auth/login')
      .set('X-Forwarded-For', '198.51.100.22')
      .send({ email: user.email, password: user.password })
      .expect(202);
    const replayed = await request(ctx.server)
      .post('/auth/mfa/verify')
      .set('X-Forwarded-For', '198.51.100.22')
      .send({ challengeId: second.body.challengeId, code: recoveryCode });
    expect(replayed.status).toBe(401);
    expect(replayed.body.code).toBe('RECOVERY_CODE_INVALID');
  });

  it('SESSION-11 refuses a step-up for an account that has not enrolled MFA', async () => {
    const user = await createStaff(ctx, { role: 'CASHIER', mfa: 'grace' });
    const challenge = await request(ctx.server)
      .post('/auth/login')
      .send({ email: user.email, password: user.password })
      .expect(202);
    // The challenge credential cannot be used for step-up at all.
    const response = await request(ctx.server)
      .post('/auth/step-up')
      .set('Authorization', `Bearer ${challenge.body.challengeId}`)
      .send({ password: user.password, purpose: 'SETTINGS' });
    expect([401, 403]).toContain(response.status);
  });

  it('SESSION-12 lists only the caller’s own sessions and revokes one', async () => {
    const user = await createStaff(ctx, {
      role: 'WAITER',
      mfa: 'enrolled',
      email: 'devices@test.local',
    });
    const phone = await login(ctx, user, { ip: '198.51.100.61' });
    const tablet = await login(ctx, user, { ip: '198.51.100.62', stepOffset: 1 });

    const listed = await request(ctx.server)
      .get('/auth/sessions')
      .set('Authorization', `Bearer ${phone.accessToken}`)
      .set('Cookie', phone.cookies)
      .expect(200);
    const sessions = (
      listed.body as { data: { id: string; expiresAt: string; current: boolean }[] }
    ).data;
    expect(sessions.length).toBeGreaterThanOrEqual(2);
    expect(sessions.filter((session) => session.current)).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain('refreshToken');

    // Revoke the *other* session so the caller's own token stays usable below.
    const target = sessions.find((session) => !session.current);
    expect(target).toBeDefined();
    const revoked = await request(ctx.server)
      .delete(`/auth/sessions/${target!.id}`)
      .set('Authorization', `Bearer ${phone.accessToken}`)
      .set('Cookie', phone.cookies)
      .set('X-CSRF-Token', phone.csrfToken);
    expect(revoked.status).toBe(204);

    // The tablet's session survives a revoke of the phone's; and the phone's own
    // refresh token is dead.
    const after = await request(ctx.server)
      .get('/auth/sessions')
      .set('Authorization', `Bearer ${phone.accessToken}`)
      .set('Cookie', phone.cookies)
      .expect(200);
    expect((after.body as { data: unknown[] }).data.length).toBe(sessions.length - 1);
    // The tablet's refresh token is dead.
    const tabletRefresh = await request(ctx.server)
      .post('/auth/refresh')
      .set('Cookie', tablet.cookies)
      .set('X-CSRF-Token', tablet.csrfToken);
    expect(tabletRefresh.status).toBe(401);
  });

  it('SESSION-13 refuses to revoke a session that belongs to another account', async () => {
    const user = await createStaff(ctx, {
      role: 'WAITER',
      mfa: 'enrolled',
      email: 'own@test.local',
    });
    const stranger = await createStaff(ctx, {
      role: 'WAITER',
      mfa: 'enrolled',
      email: 'stranger@test.local',
    });
    const mine = await login(ctx, user, { ip: '198.51.100.63' });
    const theirs = await login(ctx, stranger, { ip: '198.51.100.64' });

    const theirSessions = await request(ctx.server)
      .get('/auth/sessions')
      .set('Authorization', `Bearer ${theirs.accessToken}`)
      .expect(200);
    const theirSessionId = (theirSessions.body as { data: { id: string }[] }).data[0]!.id;

    const attempt = await request(ctx.server)
      .delete(`/auth/sessions/${theirSessionId}`)
      .set('Authorization', `Bearer ${mine.accessToken}`)
      .set('Cookie', mine.cookies)
      .set('X-CSRF-Token', mine.csrfToken);
    expect(attempt.status).toBe(404);
    expect(attempt.body.code).toBe('NOT_FOUND');
  });
});
