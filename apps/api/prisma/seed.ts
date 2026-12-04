import 'dotenv/config';
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { UsersService } from '../src/users/users.service';
import { SettingsService } from '../src/settings/settings.service';
import { AuditService } from '../src/audit/audit.service';
import { AppConfigService } from '../src/config/config.module';

/**
 * Development seed.
 *
 * Idempotent: run it as often as you like. It creates the restaurant settings
 * singleton and one account per staff role, prints the generated passwords once,
 * and never overwrites an existing account.
 *
 * The kitchen/menu/table catalogue arrives with step 4 (the schema is in place,
 * the modules are not), so this file deliberately seeds only what the foundation
 * can serve: settings, staff and an audit marker.
 *
 * REFUSES TO RUN IN PRODUCTION unless SEED_ALLOW_PRODUCTION=true is set, because
 * seeding production would hand out known-format credentials.
 */

interface SeedAccount {
  readonly role: 'ADMIN' | 'CASHIER' | 'WAITER' | 'KITCHEN';
  readonly email: string;
  readonly name: string;
  readonly envKey: string;
}

const ACCOUNTS: readonly SeedAccount[] = [
  {
    role: 'ADMIN',
    email: 'admin@bhojondine.local',
    name: 'Restaurant Owner',
    envKey: 'SEED_ADMIN_PASSWORD',
  },
  {
    role: 'CASHIER',
    email: 'cashier@bhojondine.local',
    name: 'Counter Cashier',
    envKey: 'SEED_CASHIER_PASSWORD',
  },
  {
    role: 'WAITER',
    email: 'waiter@bhojondine.local',
    name: 'Floor Waiter',
    envKey: 'SEED_WAITER_PASSWORD',
  },
  {
    role: 'KITCHEN',
    email: 'kitchen@bhojondine.local',
    name: 'Kitchen Lead',
    envKey: 'SEED_KITCHEN_PASSWORD',
  },
];

/** A password that satisfies the policy and is not derived from anything guessable. */
function generatePassword(): string {
  return `qr-${randomBytes(9).toString('base64url')}-${randomBytes(6).toString('base64url')}`;
}

async function main(): Promise<void> {
  const config = new AppConfigService();
  if (config.isProduction && process.env.SEED_ALLOW_PRODUCTION !== 'true') {
    process.stdout.write(
      'Refusing to seed a production database. Set SEED_ALLOW_PRODUCTION=true only if you mean it.\n',
    );
    process.exitCode = 1;
    return;
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const users = app.get(UsersService);
  const settingsService = app.get(SettingsService);
  const audit = app.get(AuditService);

  try {
    const settings = await settingsService.get();
    process.stdout.write(`Settings: ${settings.name.en} (${settings.currency})\n`);

    const created: { email: string; role: string; password: string }[] = [];
    const existing: string[] = [];
    let actorId: string | null = null;

    for (const account of ACCOUNTS) {
      const found = await users.findByEmail(account.email).catch(() => null);
      if (found) {
        actorId ??= found.id;
        existing.push(account.email);
        continue;
      }
      const password = process.env[account.envKey] ?? generatePassword();
      const created_account = await users.create(
        // The first account seeds the rest; a system actor is used until then.
        { id: actorId ?? '00000000-0000-4000-8000-000000000000', role: 'ADMIN' },
        {
          email: account.email,
          name: account.name,
          role: account.role,
          password,
        },
      );
      actorId ??= created_account.id;
      created.push({ email: account.email, role: account.role, password });
    }

    if (!actorId) throw new Error('No staff account could be created or found.');
    await settingsService.update(
      { id: actorId },
      {
        name: { en: 'BhojonDine Demo', bn: 'ভোজনডাইন ডেমো' },
        address: {
          en: 'House 12, Road 5, Dhanmondi, Dhaka 1205',
          bn: 'বাড়ি ১২, রোড ৫, ধানমন্ডি, ঢাকা ১২০৫',
        },
        phone: '+8801700000000',
        email: 'hello@bhojondine.local',
        vatPercent: 5,
        serviceChargePercent: 10,
        mfaEnrolmentGraceHours: 72,
        gamesEnabled: true,
        reviewsAutoPublish: false,
      },
    );

    await audit.record({
      actorId,
      actorType: 'SYSTEM',
      action: 'seed.completed',
      entity: 'Database',
      entityId: 'seed',
      metadata: { created: created.length, existing: existing.length },
    });

    process.stdout.write('\nSeed complete.\n');
    if (created.length > 0) {
      process.stdout.write('New accounts — the passwords are shown once, store them now:\n');
      for (const account of created) {
        process.stdout.write(`  ${account.role.padEnd(8)} ${account.email}  ${account.password}\n`);
      }
    }
    if (existing.length > 0) {
      process.stdout.write(`Already present: ${existing.join(', ')}\n`);
    }
    process.stdout.write(
      '\nEvery staff account must enrol TOTP at first login (QR from any authenticator app).\n' +
        'The enrolment grace window is 72 hours; after that a password alone cannot open a session.\n',
    );
  } finally {
    await app.close();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
