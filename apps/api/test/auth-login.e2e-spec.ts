import request from 'supertest';
import { base32Decode, generateTotp, totpStep } from '../src/auth/totp';
import { createStaff, createTestApp, currentTotpFor, login, TestContext } from './support/test-app';

/**
 * Login, mandatory TOTP and account lockout (D-09, D-11).
 * Test ids correspond to docs/test-cases/foundation.md (AUTH-*).
 */
describe('POST /auth/login → /auth/mfa/verify', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestApp();
  });

  afterEach(async () => {
    await ctx?.close();
  });

  const post = (path: string, body: unknown) =>
    request(ctx.server)
      .post(path)
      .send(body as object);

  it('AUTH-01 returns the same generic 401 for an unknown email and a wrong password', async () => {
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });

    const unknown = await post('/auth/login', {
      email: 'nobody@test.local',
      password: 'whatever-123456',
    });
    const wrong = await post('/auth/login', { email: user.email, password: 'wrong-password-123' });

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body.code).toBe('INVALID_CREDENTIALS');
    expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
    expect(unknown.body.detail).toBe(wrong.body.detail);
    expect(unknown.headers['content-type']).toContain('application/problem+json');
    expect(unknown.body.requestId).toBeTruthy();
  });

  it('AUTH-02 never issues tokens on the password step: every login is a challenge', async () => {
    const user = await createStaff(ctx, { role: 'KITCHEN', mfa: 'enrolled' });
    const response = await post('/auth/login', { email: user.email, password: user.password });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ mfaRequired: true, mfaEnrolmentRequired: false });
    expect(response.body.challengeId).toBeTruthy();
    expect(response.body.accessToken).toBeUndefined();
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('AUTH-03 completes the session with a valid TOTP code, for every role', async () => {
    for (const role of ['ADMIN', 'CASHIER', 'WAITER', 'KITCHEN'] as const) {
      const user = await createStaff(ctx, { role, mfa: 'enrolled' });
      const session = await login(ctx, user);
      const me = await request(ctx.server)
        .get('/auth/me')
        .set('Authorization', `Bearer ${session.accessToken}`)
        .expect(200);
      expect(me.body.role).toBe(role);
      expect(me.body.mfaEnabled).toBe(true);
      // The seed itself never leaves the database in a readable form.
      expect(JSON.stringify(me.body)).not.toContain(user.totpSecret as string);
    }
  });

  it('AUTH-04 rejects a wrong TOTP code and invalidates the challenge after five attempts', async () => {
    const user = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    const first = await post('/auth/login', { email: user.email, password: user.password }).expect(
      202,
    );
    const challengeId = first.body.challengeId as string;

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await post('/auth/mfa/verify', { challengeId, code: '000000' });
      expect(response.status).toBe(401);
      expect(response.body.code).toBe('MFA_CODE_INVALID');
    }

    // The challenge is spent. The sixth attempt is refused either by the
    // challenge counter (401) or by the account+IP limiter (429), whichever
    // layer answers first — what matters is that no session is ever issued.
    const after = await post('/auth/mfa/verify', { challengeId, code: currentTotpFor(user) });
    expect([401, 429]).toContain(after.status);
    expect(after.body.accessToken).toBeUndefined();
    expect(after.body.challengeId).toBeUndefined();
  });

  it('AUTH-05 refuses the same TOTP step twice (replay)', async () => {
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const code = currentTotpFor(user);
    const session = await login(ctx, user, { totp: code });
    expect(session.accessToken).toBeTruthy();

    const again = await post('/auth/login', { email: user.email, password: user.password }).expect(
      202,
    );
    const replay = await post('/auth/mfa/verify', { challengeId: again.body.challengeId, code });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe('MFA_CODE_INVALID');
  });

  it('AUTH-06 locks only the failing account, with Retry-After, and keeps generic 401s before that', async () => {
    const victim = await createStaff(ctx, {
      role: 'CASHIER',
      mfa: 'enrolled',
      email: 'cashier1@test.local',
    });
    const colleague = await createStaff(ctx, {
      role: 'WAITER',
      mfa: 'enrolled',
      email: 'waiter1@test.local',
    });

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const response = await post('/auth/login', {
        email: victim.email,
        password: `wrong-password-${attempt}`,
      });
      expect(response.status).toBe(401);
      expect(response.body.code).toBe('INVALID_CREDENTIALS');
    }

    // The sixth attempt is refused at the edge: the account+IP budget is spent
    // (429) and, behind it, the account itself is locked. Either way no token.
    const sixth = await post('/auth/login', { email: victim.email, password: victim.password });
    expect([423, 429]).toContain(sixth.status);
    expect(sixth.headers['retry-after']).toBeDefined();
    expect(sixth.body.accessToken).toBeUndefined();

    // From an address that has not burned its budget, the account lock is what
    // answers: the lock follows the account, not the address.
    const fromElsewhere = await request(ctx.server)
      .post('/auth/login')
      .set('X-Forwarded-For', '203.0.113.9')
      .send({ email: victim.email, password: victim.password });
    expect(fromElsewhere.status).toBe(423);
    expect(fromElsewhere.body.code).toBe('ACCOUNT_LOCKED');
    expect(Number(fromElsewhere.headers['retry-after'])).toBeGreaterThan(0);

    // A colleague is untouched, and so is another account's budget.
    await login(ctx, colleague, { ip: '198.51.100.44' });
  });

  it('AUTH-07 gives a grace window to a new account, then requires enrolment', async () => {
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'grace' });
    const response = await post('/auth/login', { email: user.email, password: user.password });

    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({ mfaRequired: true, mfaEnrolmentRequired: true });
    expect(response.body.mfaGraceEndsAt).toBeTruthy();
    expect(response.body.accessToken).toBeUndefined();
  });

  it('AUTH-08 fails closed with 403 MFA_ENROLMENT_REQUIRED once the grace window closed', async () => {
    const user = await createStaff(ctx, {
      role: 'KITCHEN',
      mfa: 'grace',
      graceEndsAt: new Date(Date.now() - 1000),
    });
    const response = await post('/auth/login', { email: user.email, password: user.password });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('MFA_ENROLMENT_REQUIRED');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('AUTH-09 lets a grace account enrol with the challenge token, then demands TOTP', async () => {
    const started = Date.now();
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'grace' });
    const challenge = await post('/auth/login', {
      email: user.email,
      password: user.password,
    }).expect(202);
    const challengeId = challenge.body.challengeId as string;

    // The challenge token works for enrolment…
    const enroll = await request(ctx.server)
      .post('/auth/mfa/enroll')
      .set('Authorization', `Bearer ${challengeId}`)
      .expect(200);
    expect(enroll.body.otpauthUri).toContain('otpauth://totp/');
    expect(enroll.headers['cache-control']).toBe('no-store');

    // …and nothing else: the grace credential cannot read staff data.
    const me = await request(ctx.server)
      .get('/auth/me')
      .set('Authorization', `Bearer ${challengeId}`);
    expect(me.status).toBe(401);

    const secret = new URL(enroll.body.otpauthUri as string).searchParams.get('secret') as string;
    const code = generateTotp(base32Decode(secret), totpStep(Date.now()));

    const confirm = await request(ctx.server)
      .post('/auth/mfa/confirm')
      .set('Authorization', `Bearer ${challengeId}`)
      .send({ code })
      .expect(200);
    expect(confirm.body.recoveryCodes).toHaveLength(10);

    // Enrolled: the next password login is a challenge, not a session.
    const after = await post('/auth/login', { email: user.email, password: user.password }).expect(
      202,
    );
    expect(after.body.mfaEnrolmentRequired).toBe(false);

    // The account can now log in normally. The enrolment code's own time-step is
    // already burned, so the next window is used — which is exactly the replay
    // protection working.
    const user2 = { ...user, totpSecret: secret, mfaEnabled: true };
    const session = await login(ctx, user2, { stepOffset: 1 });
    expect(session.accessToken).toBeTruthy();
    expect(Date.now() - started).toBeLessThan(30_000);
  });

  it('AUTH-10 rejects a malformed body and unknown keys with 422', async () => {
    const badEmail = await post('/auth/login', { email: 'not-an-email', password: 'x' });
    expect(badEmail.status).toBe(422);
    expect(badEmail.body.code).toBe('VALIDATION_FAILED');
    expect(badEmail.body.errors?.[0]?.path).toBe('email');

    const extraKey = await post('/auth/login', {
      email: 'a@b.test',
      password: 'abcdefghijkl',
      isAdmin: true,
    });
    expect(extraKey.status).toBe(422);
    expect(extraKey.body.code).toBe('VALIDATION_FAILED');
  });

  it('AUTH-11 rejects a deactivated account with the same generic error', async () => {
    const user = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled', isActive: false });
    const response = await post('/auth/login', { email: user.email, password: user.password });
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('AUTH-12 treats the email case-insensitively', async () => {
    const user = await createStaff(ctx, {
      role: 'WAITER',
      mfa: 'enrolled',
      email: 'mixed@test.local',
    });
    const response = await post('/auth/login', {
      email: 'MIXED@TEST.LOCAL',
      password: user.password,
    });
    expect(response.status).toBe(202);
  });
});
