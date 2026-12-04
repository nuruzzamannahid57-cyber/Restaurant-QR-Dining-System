import request from 'supertest';
import {
  createStaff,
  createTestApp,
  login,
  Session,
  StaffFixture,
  stepUp,
  TestContext,
} from './support/test-app';

/** Staff administration, settings and the audit trail (D-09, D-15, D-19). */
describe('admin surface', () => {
  let ctx: TestContext;
  let admin: StaffFixture;
  let session: Session;

  beforeEach(async () => {
    ctx = await createTestApp();
    admin = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled', email: 'owner@test.local' });
    session = await login(ctx, admin);
  });

  afterEach(async () => {
    await ctx?.close();
  });

  const asAdmin = (method: 'get' | 'post' | 'patch', path: string) =>
    request(ctx.server)
      [method](path)
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken);

  it('ADMIN-01 creates a staff account with a bounded MFA grace window', async () => {
    const token = await stepUp(ctx, admin, session, 'USER_MANAGEMENT');
    const response = await asAdmin('post', '/admin/users')
      .set('X-Step-Up-Token', token)
      .send({
        email: 'new.waiter@test.local',
        name: 'New Waiter',
        role: 'WAITER',
        password: 'a-strong-initial-passphrase',
      })
      .expect(201);

    expect(response.body).toMatchObject({
      email: 'new.waiter@test.local',
      role: 'WAITER',
      mfaRequired: true,
      mfaEnabled: false,
    });
    const graceEnds = new Date(response.body.mfaGraceEndsAt as string).getTime();
    const expected = Date.now() + 72 * 60 * 60 * 1000;
    expect(Math.abs(graceEnds - expected)).toBeLessThan(60_000);
    // No password hash or secret ever appears in a response.
    expect(JSON.stringify(response.body)).not.toContain('argon2');
  });

  it('ADMIN-02 refuses the mutation without a step-up token', async () => {
    const response = await asAdmin('post', '/admin/users').send({
      email: 'x@test.local',
      name: 'X',
      role: 'WAITER',
      password: 'a-strong-initial-passphrase',
    });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('STEP_UP_REQUIRED');
  });

  it('ADMIN-03 rejects a duplicate email and a weak password', async () => {
    const token = await stepUp(ctx, admin, session, 'USER_MANAGEMENT');
    const duplicate = await asAdmin('post', '/admin/users').set('X-Step-Up-Token', token).send({
      email: admin.email,
      name: 'Clone',
      role: 'WAITER',
      password: 'another-strong-passphrase',
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe('EMAIL_ALREADY_EXISTS');

    const weak = await asAdmin('post', '/admin/users')
      .set('X-Step-Up-Token', token)
      .send({ email: 'weak@test.local', name: 'Weak', role: 'WAITER', password: 'password1234' });
    expect(weak.status).toBe(422);
    expect(weak.body.code).toBe('PASSWORD_POLICY_VIOLATION');
  });

  it('ADMIN-04 audits the creation with the acting administrator', async () => {
    const token = await stepUp(ctx, admin, session, 'USER_MANAGEMENT');
    const created = await asAdmin('post', '/admin/users')
      .set('X-Step-Up-Token', token)
      .send({
        email: 'audited@test.local',
        name: 'Audited',
        role: 'KITCHEN',
        password: 'a-strong-initial-passphrase',
      })
      .expect(201);

    const audit = await asAdmin(
      'get',
      `/admin/audit?entity=User&entityId=${created.body.id as string}`,
    );
    expect(audit.status).toBe(200);
    const actions = (audit.body.data as { action: string; actorId: string }[]).map(
      (row) => row.action,
    );
    expect(actions).toContain('user.created');
    expect((audit.body.data as { actorId: string }[])[0]?.actorId).toBe(admin.id);
  });

  it('ADMIN-05 protects the last administrator and self-service changes', async () => {
    const token = await stepUp(ctx, admin, session, 'USER_MANAGEMENT');

    const selfDemote = await asAdmin('patch', `/admin/users/${admin.id}`)
      .set('X-Step-Up-Token', token)
      .send({ role: 'WAITER' });
    expect(selfDemote.status).toBe(403);
    expect(selfDemote.body.code).toBe('SELF_ACTION_FORBIDDEN');

    const selfDeactivate = await asAdmin('patch', `/admin/users/${admin.id}`)
      .set('X-Step-Up-Token', token)
      .send({ isActive: false });
    expect(selfDeactivate.status).toBe(403);
    expect(selfDeactivate.body.code).toBe('SELF_ACTION_FORBIDDEN');

    // A second admin can be demoted only while another active admin remains.
    const second = await createStaff(ctx, {
      role: 'ADMIN',
      mfa: 'enrolled',
      email: 'second@test.local',
    });
    await asAdmin('patch', `/admin/users/${second.id}`)
      .set('X-Step-Up-Token', token)
      .send({ role: 'CASHIER' })
      .expect(200);

    const freshToken = await stepUp(ctx, admin, session, 'USER_MANAGEMENT');
    const promoteBack = await asAdmin('patch', `/admin/users/${second.id}`)
      .set('X-Step-Up-Token', freshToken)
      .send({ role: 'ADMIN' })
      .expect(200);
    expect(promoteBack.body.role).toBe('ADMIN');
  });

  it('ADMIN-06 demoting an admin revokes their live sessions', async () => {
    const second = await createStaff(ctx, {
      role: 'ADMIN',
      mfa: 'enrolled',
      email: 'second2@test.local',
    });
    const secondSession = await login(ctx, second, { ip: '198.51.100.31' });

    const token = await stepUp(ctx, admin, session, 'USER_MANAGEMENT');
    await asAdmin('patch', `/admin/users/${second.id}`)
      .set('X-Step-Up-Token', token)
      .send({ role: 'CASHIER' })
      .expect(200);

    const refresh = await request(ctx.server)
      .post('/auth/refresh')
      .set('Cookie', secondSession.cookies)
      .set('X-CSRF-Token', secondSession.csrfToken);
    expect(refresh.status).toBe(401);
  });

  it('ADMIN-07 resets MFA and password for another account, never for itself', async () => {
    const target = await createStaff(ctx, {
      role: 'CASHIER',
      mfa: 'enrolled',
      email: 'lockout@test.local',
    });
    const token = await stepUp(ctx, admin, session, 'USER_MANAGEMENT');

    const reset = await asAdmin('post', `/admin/users/${target.id}/mfa/reset`)
      .set('X-Step-Up-Token', token)
      .expect(200);
    expect(reset.body.mfaEnabled).toBe(false);
    expect(reset.body.mfaGraceEndsAt).toBeTruthy();

    const resetPassword = await asAdmin('post', `/admin/users/${target.id}/password-reset`)
      .set('X-Step-Up-Token', token)
      .send({ newPassword: 'a-temporary-passphrase-77' })
      .expect(204);
    expect(resetPassword.body).toEqual({});

    const self = await asAdmin('post', `/admin/users/${admin.id}/mfa/reset`).set(
      'X-Step-Up-Token',
      token,
    );
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('SELF_ACTION_FORBIDDEN');
  });

  it('ADMIN-08 clears a lockout without waiting out the backoff', async () => {
    const target = await createStaff(ctx, {
      role: 'WAITER',
      mfa: 'enrolled',
      email: 'locked@test.local',
      failedLoginCount: 6,
      lockedUntil: new Date(Date.now() + 10 * 60 * 1000),
    });

    const blocked = await request(ctx.server)
      .post('/auth/login')
      .send({ email: target.email, password: target.password });
    expect(blocked.status).toBe(423);

    const token = await stepUp(ctx, admin, session, 'USER_MANAGEMENT');
    const unlocked = await asAdmin('post', `/admin/users/${target.id}/unlock`)
      .set('X-Step-Up-Token', token)
      .expect(200);
    expect(unlocked.body.mfaGraceEndsAt).toBeNull();

    const ok = await request(ctx.server)
      .post('/auth/login')
      .set('X-Forwarded-For', '198.51.100.41')
      .send({ email: target.email, password: target.password });
    expect(ok.status).toBe(202);
  });

  it('ADMIN-09 lists users with cursor pagination and filters', async () => {
    for (let index = 0; index < 3; index += 1) {
      await createStaff(ctx, { role: 'WAITER', email: `list-${index}@test.local` });
    }
    const first = await asAdmin('get', '/admin/users?limit=2').expect(200);
    expect(first.body.data).toHaveLength(2);
    expect(first.body.nextCursor).toBeTruthy();

    const next = await asAdmin(
      'get',
      `/admin/users?limit=2&cursor=${first.body.nextCursor as string}`,
    ).expect(200);
    expect(next.body.data.length).toBeGreaterThan(0);
    const firstIds = (first.body.data as { id: string }[]).map((row) => row.id);
    expect(firstIds).not.toContain((next.body.data as { id: string }[])[0]?.id);

    const waiters = await asAdmin('get', '/admin/users?role=WAITER').expect(200);
    expect((waiters.body.data as { role: string }[]).every((row) => row.role === 'WAITER')).toBe(
      true,
    );
  });

  it('ADMIN-10 validates settings, refuses a venue range that covers the internet', async () => {
    const token = await stepUp(ctx, admin, session, 'SETTINGS');
    const everything = await asAdmin('patch', '/admin/settings')
      .set('X-Step-Up-Token', token)
      .send({ venueIpRanges: ['0.0.0.0/0'] });
    expect(everything.status).toBe(422);
    expect(everything.body.code).toBe('SETTINGS_INVALID');

    const nonsense = await asAdmin('patch', '/admin/settings')
      .set('X-Step-Up-Token', token)
      .send({ venueIpRanges: ['not-a-cidr'] });
    expect(nonsense.status).toBe(422);

    const invalidGrace = await asAdmin('patch', '/admin/settings')
      .set('X-Step-Up-Token', token)
      .send({ mfaEnrolmentGraceHours: 1000 });
    expect(invalidGrace.status).toBe(422);
  });

  it('ADMIN-11 applies a valid settings change and audits before/after', async () => {
    const token = await stepUp(ctx, admin, session, 'SETTINGS');
    const updated = await asAdmin('patch', '/admin/settings')
      .set('X-Step-Up-Token', token)
      .send({
        venueIpRanges: ['10.20.7.0/24'],
        mfaEnrolmentGraceHours: 24,
        vatPercent: 7.5,
        name: { en: 'BhojonDine Dhaka', bn: 'ভোজনডাইন ঢাকা' },
      })
      .expect(200);

    expect(updated.body.venueIpRanges).toEqual(['10.20.7.0/24']);
    expect(updated.body.mfaEnrolmentGraceHours).toBe(24);
    expect(updated.body.vatPercent).toBe(7.5);
    expect(updated.body.name.bn).toBe('ভোজনডাইন ঢাকা');

    const audit = await asAdmin('get', '/admin/audit?action=settings.updated').expect(200);
    const row = (
      audit.body.data as { before: Record<string, unknown>; after: Record<string, unknown> }[]
    )[0];
    expect(row?.after).toMatchObject({
      venueIpRanges: ['10.20.7.0/24'],
      mfaEnrolmentGraceHours: 24,
    });
    expect(row?.before).toMatchObject({ mfaEnrolmentGraceHours: 72 });
  });

  it('ADMIN-12 refuses an unknown settings key (no mass assignment)', async () => {
    const token = await stepUp(ctx, admin, session, 'SETTINGS');
    const response = await asAdmin('patch', '/admin/settings')
      .set('X-Step-Up-Token', token)
      .send({ sessionRetentionDays: 90, isSuperUser: true });
    expect(response.status).toBe(422);
  });
});
