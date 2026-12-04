import { Test } from '@nestjs/testing';
import { DiscoveryModule } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { StaffRole } from '@qrdining/shared';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { AppConfigService } from '../../src/config/config.module';
import { DB } from '../../src/database/database.module';
import { Db } from '../../src/database/db.port';
import { PasswordService } from '../../src/auth/password.service';
import { MfaService } from '../../src/auth/mfa.service';
import { base32Decode, generateTotp, totpStep } from '../../src/auth/totp';
import { defaultSettings } from '../../src/settings/defaults';
import { SettingsRow } from '../../src/database/db.types';
import { MAILER, MailerPort } from '../../src/mail/mailer.port';

export interface TestContext {
  readonly app: INestApplication;
  readonly db: Db;
  readonly server: ReturnType<INestApplication['getHttpServer']>;
  close(): Promise<void>;
}

/** Boot the real application (all guards, filters, middleware) against the in-memory driver. */
export async function createTestApp(
  settings: Partial<SettingsRow> = {},
  options: { listen?: boolean; mailer?: MailerPort } = {},
): Promise<TestContext> {
  // The gateway is never defaulted by the application (see env.schema.ts); the
  // test harness therefore has to ask for the mock by name and supply a secret.
  process.env.PAYMENT_GATEWAY ??= 'mock';
  process.env.MOCK_GATEWAY_SECRET ??= '4f8b2c9d1e6a7b30c5d9e2f7a1b4c806d3e7f2a9b5c1d8e4';
  // DiscoveryModule is added here, not to AppModule: only the authorization-
  // matrix test needs to enumerate controllers.
  const builder = Test.createTestingModule({
    imports: [AppModule, DiscoveryModule],
  });
  // A test that needs a broken mail server substitutes the transport here rather
  // than in the module graph: production never sees this path.
  if (options.mailer) builder.overrideProvider(MAILER).useValue(options.mailer);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
  configureApp(app, app.get(AppConfigService));
  await app.init();
  // Socket.IO only attaches to the HTTP server once the application is actually
  // listening, so the realtime suite asks for a real (ephemeral) port.
  if (options.listen) await app.listen(0);
  const db = app.get<Db>(DB);
  // The singleton row starts with production defaults; tests may override.
  if (Object.keys(settings).length > 0) {
    await db.settings.update(settings);
  }
  return {
    app,
    db,
    server: app.getHttpServer(),
    close: async () => {
      await app.close();
    },
  };
}

export interface StaffFixture {
  readonly id: string;
  readonly email: string;
  readonly password: string;
  readonly role: StaffRole;
  readonly totpSecret?: string;
  readonly mfaEnabled: boolean;
  readonly graceEndsAt?: Date | null;
}

/**
 * Insert a staff account directly. Creating accounts through the API would need a
 * step-up token, which would need an account — this is the one place the test
 * suite bypasses the API, and it bypasses *authorisation*, not validation.
 */
export async function createStaff(
  ctx: TestContext,
  options: {
    role?: StaffRole;
    email?: string;
    password?: string;
    name?: string;
    mfa?: 'enrolled' | 'grace' | 'none';
    graceEndsAt?: Date | null;
    isActive?: boolean;
    failedLoginCount?: number;
    lockedUntil?: Date | null;
  } = {},
): Promise<StaffFixture> {
  const role = options.role ?? 'WAITER';
  const email = options.email ?? `${role.toLowerCase()}-${randomUUID().slice(0, 8)}@test.local`;
  const password = options.password ?? 'correct horse battery staple';
  const passwordHash = await ctx.app.get(PasswordService).hash(password);
  const mfaService = ctx.app.get(MfaService);

  const now = new Date();
  const user = await ctx.db.users.create({
    email,
    name: options.name ?? role,
    phone: null,
    role,
    isActive: options.isActive ?? true,
    passwordHash,
    passwordChangedAt: now,
    lastLoginAt: null,
    failedLoginCount: options.failedLoginCount ?? 0,
    lockedUntil: options.lockedUntil ?? null,
    mfaEnabled: false,
    mfaRequired: true,
    mfaSecretEncrypted: null,
    mfaEnrolledAt: null,
    mfaLastUsedAt: null,
    mfaLastUsedStep: null,
    mfaGraceEndsAt:
      options.graceEndsAt !== undefined
        ? options.graceEndsAt
        : options.mfa === 'enrolled'
          ? null
          : new Date(now.getTime() + 72 * 60 * 60 * 1000),
  });

  if (options.mfa === 'enrolled') {
    const enrolment = await mfaService.startEnrolment(user);
    await ctx.db.users.update(user.id, {
      mfaEnabled: true,
      mfaEnrolledAt: now,
      mfaGraceEndsAt: null,
    });
    return { id: user.id, email, password, role, totpSecret: enrolment.secret, mfaEnabled: true };
  }

  return {
    id: user.id,
    email,
    password,
    role,
    mfaEnabled: false,
    graceEndsAt: user.mfaGraceEndsAt,
  };
}

export interface Session {
  readonly accessToken: string;
  readonly csrfToken: string;
  readonly cookies: string[];
  readonly userId: string;
}

/** Log in through the real endpoint, including the TOTP step when enrolled. */
export async function login(
  ctx: TestContext,
  user: StaffFixture,
  options: { ip?: string; totp?: string; stepOffset?: number } = {},
): Promise<Session> {
  const agent = request.agent(ctx.server);
  const ip = options.ip ?? '127.0.0.1';
  const first = await agent
    .post('/auth/login')
    .set('X-Forwarded-For', ip)
    .send({ email: user.email, password: user.password })
    .expect(202);

  const challengeId = first.body.challengeId as string;
  const code = options.totp ?? currentTotpFor(user, options.stepOffset ?? 0);
  const verified = await agent
    .post('/auth/mfa/verify')
    .set('X-Forwarded-For', ip)
    .send({ challengeId, code })
    .expect(200);

  const setCookie = verified.headers['set-cookie'] as unknown as string[] | undefined;
  return {
    accessToken: verified.body.accessToken as string,
    csrfToken: verified.body.csrfToken as string,
    cookies: setCookie ?? [],
    userId: user.id,
  };
}

/** Current TOTP code; `stepOffset` moves forward a window for back-to-back logins. */
export function currentTotpFor(user: StaffFixture, stepOffset = 0): string {
  if (!user.totpSecret) throw new Error('Fixture has no TOTP secret');
  return generateTotp(base32Decode(user.totpSecret), totpStep(Date.now()) + stepOffset);
}

/** Valid but distinct step-up token for a sensitive route. */
export async function stepUp(
  ctx: TestContext,
  user: StaffFixture,
  session: Session,
  purpose = 'SETTINGS',
): Promise<string> {
  const response = await request(ctx.server)
    .post('/auth/step-up')
    .set('Authorization', `Bearer ${session.accessToken}`)
    .set('Cookie', session.cookies)
    .set('X-CSRF-Token', session.csrfToken)
    .send({ password: user.password, totp: currentTotpFor(user, 1), purpose })
    .expect(200);
  return response.body.stepUpToken as string;
}

export function cookieValue(cookies: readonly string[], name: string): string | undefined {
  for (const cookie of cookies) {
    const [pair] = cookie.split(';');
    const [key, value] = (pair ?? '').split('=');
    if (key === name) return value;
  }
  return undefined;
}

export { request, defaultSettings };
