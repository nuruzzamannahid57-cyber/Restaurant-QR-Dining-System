import request from 'supertest';
import { AuditService } from '../src/audit/audit.service';
import { AuditLogRow } from '../src/database/db.types';
import { createStaff, createTestApp, login, TestContext } from './support/test-app';

/** Hash-chained audit trail (D-15). */
describe('audit trail', () => {
  let ctx: TestContext;
  let audit: AuditService;

  beforeEach(async () => {
    ctx = await createTestApp();
    audit = ctx.app.get(AuditService);
  });

  afterEach(async () => {
    await ctx?.close();
  });

  it('AUDIT-01 chains appends and verifies an untouched chain', async () => {
    await audit.record({ action: 'test.one', entity: 'Test', entityId: '1', after: { a: 1 } });
    await audit.record({ action: 'test.two', entity: 'Test', entityId: '1', after: { a: 2 } });
    await audit.record({ action: 'test.three', entity: 'Test', entityId: '1' });

    const result = await audit.verify();
    expect(result.ok).toBe(true);
    expect(result.checked).toBe(3);
    expect(result.firstBrokenSeq).toBeNull();
  });

  it('AUDIT-02 links each row to the previous hash', async () => {
    await audit.record({ action: 'test.one', entity: 'Test' });
    await audit.record({ action: 'test.two', entity: 'Test' });
    const page = await ctx.db.audit.pageAscending(null, 10);
    expect(page[0]?.prevHash).toBeNull();
    expect(page[1]?.prevHash).toBe(page[0]?.hash);
    expect(page[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('AUDIT-03 detects a modified row', async () => {
    await audit.record({ action: 'test.one', entity: 'Test' });
    await audit.record({ action: 'test.two', entity: 'Test', after: { amount: '10.00' } });
    await audit.record({ action: 'test.three', entity: 'Test' });

    const rows = (ctx.db as unknown as { auditRows: AuditLogRow[] }).auditRows;
    (rows[1] as AuditLogRow).after = { amount: '999.00' };

    const result = await audit.verify();
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('does not match its hash');
    expect(result.firstBrokenSeq).toBe(rows[1]?.seq.toString());
  });

  it('AUDIT-04 detects a removed row (the chain no longer links)', async () => {
    await audit.record({ action: 'test.one', entity: 'Test' });
    await audit.record({ action: 'test.two', entity: 'Test' });
    await audit.record({ action: 'test.three', entity: 'Test' });

    const rows = (ctx.db as unknown as { auditRows: AuditLogRow[] }).auditRows;
    rows.splice(1, 1);

    const result = await audit.verify();
    expect(result.ok).toBe(false);
  });

  it('AUDIT-05 keeps the chain intact under concurrent appends', async () => {
    await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        audit.record({ action: 'test.concurrent', entity: 'Test', metadata: { index } }),
      ),
    );
    const result = await audit.verify();
    expect(result.ok).toBe(true);
    expect(result.checked).toBe(25);
  });

  it('AUDIT-06 writes login failures and success into the chain with no PII', async () => {
    const user = await createStaff(ctx, {
      role: 'WAITER',
      mfa: 'enrolled',
      email: 'audited-login@test.local',
    });

    await request(ctx.server)
      .post('/auth/login')
      .send({ email: user.email, password: 'wrong-password-value' });

    await login(ctx, user);

    const rows = await ctx.db.audit.list({ limit: 50 });
    const actions = rows.map((row) => row.action);
    expect(actions).toContain('auth.login_failed');
    expect(actions).toContain('auth.login_succeeded');
    const serialised = JSON.stringify(rows, (_key, value) =>
      typeof value === 'bigint' ? value.toString() : value,
    );
    expect(serialised).not.toContain('wrong-password-value');
    expect(serialised).not.toContain(user.password);
  });

  it('AUDIT-07 exposes the verification endpoint to administrators only', async () => {
    const admin = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    const session = await login(ctx, admin);
    await audit.record({ action: 'test.one', entity: 'Test' });

    const authorized = await request(ctx.server)
      .get('/admin/audit/verify')
      .set('Authorization', `Bearer ${session.accessToken}`);
    expect(authorized.status).toBe(200);
    expect(authorized.body.ok).toBe(true);
    expect(authorized.body.checked).toBeGreaterThan(0);

    const waiter = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const waiterSession = await login(ctx, waiter, { ip: '198.51.100.51' });
    const forbidden = await request(ctx.server)
      .get('/admin/audit/verify')
      .set('Authorization', `Bearer ${waiterSession.accessToken}`);
    expect(forbidden.status).toBe(403);
  });
});
