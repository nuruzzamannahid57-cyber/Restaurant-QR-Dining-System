import { randomUUID } from 'node:crypto';
import { PrismaDb } from '../src/database/prisma.db';
import { AuditService } from '../src/audit/audit.service';
import { createTestApp, TestContext } from './support/test-app';

/**
 * Prisma driver against a real PostgreSQL 16 (CI only).
 *
 * Run with `TEST_PERSISTENCE=prisma npm run test:e2e` and a DATABASE_URL that
 * points at a migrated database. Everything here is additive (unique emails,
 * appended audit rows) so it can run against a shared database without cleanup.
 */
const enabled = process.env.TEST_PERSISTENCE === 'prisma';

const describeIfDatabase = enabled ? describe : describe.skip;

describeIfDatabase('PrismaDb adapter (PostgreSQL)', () => {
  let ctx: TestContext;
  let db: PrismaDb;

  beforeAll(async () => {
    ctx = await createTestApp();
    db = ctx.db as unknown as PrismaDb;
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('PDB-01 reports the prisma driver and reaches the database', async () => {
    expect(db.driver).toBe('prisma');
    const settings = await db.settings.get();
    expect(settings.id).toBe(1);
    expect(settings.currency).toBe('BDT');
  });

  it('PDB-02 creates and reads a user with every nullable column round-tripping', async () => {
    const email = `adapter-${randomUUID()}@test.local`;
    const created = await db.users.create({
      email,
      name: 'Adapter Probe',
      phone: '+8801700000001',
      role: 'CASHIER',
      isActive: true,
      passwordHash: '$argon2id$v=19$m=8192,t=2,p=1$c2FsdA$aGFzaA',
      passwordChangedAt: new Date('2026-01-02T03:04:05.000Z'),
      lastLoginAt: null,
      failedLoginCount: 3,
      lockedUntil: new Date('2026-01-02T04:00:00.000Z'),
      mfaEnabled: false,
      mfaRequired: true,
      mfaSecretEncrypted: null,
      mfaEnrolledAt: null,
      mfaLastUsedAt: null,
      mfaLastUsedStep: null,
      mfaGraceEndsAt: new Date('2026-01-05T03:04:05.000Z'),
    });

    expect(created.id).toEqual(expect.any(String));
    expect(created.passwordChangedAt.toISOString()).toBe('2026-01-02T03:04:05.000Z');
    expect(created.lockedUntil?.toISOString()).toBe('2026-01-02T04:00:00.000Z');
    expect(created.mfaLastUsedStep).toBeNull();

    const byEmail = await db.users.byEmail(email);
    expect(byEmail?.id).toBe(created.id);
    expect(byEmail?.failedLoginCount).toBe(3);

    const updated = await db.users.update(created.id, { failedLoginCount: 0, lockedUntil: null });
    expect(updated.failedLoginCount).toBe(0);
    expect(updated.lockedUntil).toBeNull();

    const page = await db.users.list({ role: 'CASHIER', limit: 5, cursorId: null });
    expect(page.some((row) => row.id === created.id)).toBe(true);
  });

  it('PDB-03 persists settings updates and converts Decimal to a string', async () => {
    const before = await db.settings.get();
    const updated = await db.settings.update({
      vatPercent: '7.50',
      venueIpRanges: ['10.20.7.0/24'],
    });
    expect(updated.vatPercent).toBe('7.50');
    expect(updated.venueIpRanges).toEqual(['10.20.7.0/24']);

    // Restore so the rest of the run sees defaults.
    await db.settings.update({
      vatPercent: before.vatPercent,
      venueIpRanges: before.venueIpRanges,
    });
  });

  it('PDB-04 stores refresh tokens, finds them by hash and revokes a family', async () => {
    const user = await createProbeUser(db);
    const familyId = randomUUID();
    const created = await db.refreshTokens.create({
      userId: user.id,
      tokenHash: `hash-${randomUUID()}`,
      familyId,
      expiresAt: new Date(Date.now() + 86_400_000),
      lastUsedAt: null,
      revokedAt: null,
      revokedReason: null,
      userAgent: 'jest',
      ip: '127.0.0.1',
      deviceLabel: 'test',
    });

    const found = await db.refreshTokens.byHash(created.tokenHash);
    expect(found?.id).toBe(created.id);

    const revoked = await db.refreshTokens.revokeFamily(familyId, 'test');
    expect(revoked).toBe(1);
    const again = await db.refreshTokens.byHash(created.tokenHash);
    expect(again?.revokedReason).toBe('test');
  });

  it('PDB-05 appends to the audit chain and verifies it', async () => {
    const auditor = ctx.app.get(AuditService);
    await auditor.record({
      action: 'test.prisma_adapter',
      entity: 'Probe',
      entityId: randomUUID(),
      metadata: { nested: { at: '2026-01-02T00:00:00.000Z', amount: '12.34' } },
    });

    const result = await auditor.verify();
    expect(result.ok).toBe(true);
    expect(result.checked).toBeGreaterThan(0);
  });

  it('PDB-06 replaces, reads and consumes recovery codes', async () => {
    const user = await createProbeUser(db);
    await db.recoveryCodes.replaceAll(user.id, ['hash-a', 'hash-b']);
    const unused = await db.recoveryCodes.listUnusedByUser(user.id);
    expect(unused).toHaveLength(2);

    await db.recoveryCodes.markUsed(unused[0]!.id, new Date());
    const after = await db.recoveryCodes.listUnusedByUser(user.id);
    expect(after).toHaveLength(1);
    expect(after[0]?.codeHash).toBe('hash-b');
  });
});

async function createProbeUser(db: PrismaDb) {
  return db.users.create({
    email: `probe-${randomUUID()}@test.local`,
    name: 'Probe',
    phone: null,
    role: 'WAITER',
    isActive: true,
    passwordHash: '$argon2id$v=19$m=8192,t=2,p=1$c2FsdA$aGFzaA',
    passwordChangedAt: new Date(),
    lastLoginAt: null,
    failedLoginCount: 0,
    lockedUntil: null,
    mfaEnabled: false,
    mfaRequired: true,
    mfaSecretEncrypted: null,
    mfaEnrolledAt: null,
    mfaLastUsedAt: null,
    mfaLastUsedStep: null,
    mfaGraceEndsAt: null,
  });
}
