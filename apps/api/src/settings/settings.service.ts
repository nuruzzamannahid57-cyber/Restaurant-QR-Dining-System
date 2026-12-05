import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { toMoneyString } from '@qrdining/shared';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { SettingsRow } from '../database/db.types';
import { ApiError } from '../common/problem';
import { invalidVenueRanges } from '../traffic/ip';
import { TrafficService } from '../traffic/traffic.service';
import { AuditService } from '../audit/audit.service';
import { AppConfigService } from '../config/config.module';
import { SettingsPatch } from './dto';
import { SettingsView, toSettingsView } from './settings.view';

export interface ActingAdmin {
  readonly id: string;
}

/**
 * The settings singleton.
 *
 * Two responsibilities beyond CRUD:
 *  - validate the venue CIDR list (a bad range is the difference between "venue
 *    traffic is keyed per device" and "everything is off-site"), and
 *  - push the traffic-relevant values into `TrafficService`, which is read on
 *    every request and must never do a database round-trip to classify an IP.
 */
@Injectable()
export class SettingsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly traffic: TrafficService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    // Boot-time load: a restart re-reads the venue ranges from the database, so
    // an admin edit is never lost by a deploy.
    await this.loadTrafficConfig();
  }

  private async loadTrafficConfig(): Promise<void> {
    try {
      const settings = await this.db.settings.get();
      // First boot has no stored list yet, so the deployment's own ranges seed it.
      // Once an admin saves the list, the database wins and the env value is inert.
      const ranges =
        settings.venueIpRanges.length > 0
          ? settings.venueIpRanges
          : this.config.all.venueIpRangesSeed;
      this.traffic.updateVenueRanges(ranges);
      this.traffic.updateTrustedProxyHops(settings.trustedProxyHops);
    } catch {
      // A database that is not reachable at boot must not stop the process: the
      // readiness probe reports it, and classification falls back to OFF_SITE.
      this.traffic.updateVenueRanges([]);
    }
  }

  async get(): Promise<SettingsView> {
    return toSettingsView(await this.db.settings.get());
  }

  async update(actor: ActingAdmin, patch: SettingsPatch): Promise<SettingsView> {
    const before = await this.db.settings.get();

    if (patch.venueIpRanges) {
      const problems = invalidVenueRanges(patch.venueIpRanges);
      if (problems.length > 0) {
        throw new ApiError('SETTINGS_INVALID', problems.join('; '), {
          errors: problems.map((message) => ({ path: 'venueIpRanges', message })),
        });
      }
    }

    const data = toRowPatch(patch);
    const after = await this.db.settings.update(data);

    this.traffic.updateVenueRanges(after.venueIpRanges);
    this.traffic.updateTrustedProxyHops(after.trustedProxyHops);

    const changed = diffSettings(before, after);
    await this.audit.record({
      action: 'settings.updated',
      entity: 'RestaurantSettings',
      entityId: '1',
      actorId: actor.id,
      before: changed.before,
      after: changed.after,
      metadata: { keys: Object.keys(changed.after) },
    });

    return toSettingsView(after);
  }

  /** Raw row access for other modules (grace windows, thresholds). */
  async row(): Promise<SettingsRow> {
    return this.db.settings.get();
  }
}

const MONEY_KEYS = new Set([
  'largeCashMfaThreshold',
  'dualControlRefundThreshold',
  'gamePrizeDiscountValue',
  'gamePrizeMinBillAmount',
  'gamePrizeMaxDiscountAmount',
  'gamePrizeDailyBudgetAmount',
]);
const PERCENT_KEYS = new Set(['vatPercent', 'serviceChargePercent']);

function toRowPatch(patch: SettingsPatch): Partial<Omit<SettingsRow, 'id' | 'updatedAt'>> {
  // Prototype-less: keys come from the request body, and only keys that the
  // schema already accepted are copied in below.
  const data = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (key === 'name') {
      const name = value as { en: string; bn?: string };
      data.nameEn = name.en;
      if (name.bn !== undefined) data.nameBn = name.bn;
      continue;
    }
    if (key === 'address') {
      const address = value as { en?: string | null; bn?: string | null };
      if (address.en !== undefined) data.addressEn = address.en;
      if (address.bn !== undefined) data.addressBn = address.bn;
      continue;
    }
    // Both are decimal strings in the row: an amount and a rate are formatted the
    // same way, and `toMoneyString` keeps "7.5" from becoming a float on the way in.
    if (MONEY_KEYS.has(key) || PERCENT_KEYS.has(key)) {
      if (typeof value !== 'string' && typeof value !== 'number') {
        throw new ApiError('SETTINGS_INVALID', `${key} must be a decimal number.`);
      }
      data[key] = toMoneyString(value);
      continue;
    }
    data[key] = value;
  }
  return data as Partial<Omit<SettingsRow, 'id' | 'updatedAt'>>;
}

function diffSettings(
  before: SettingsRow,
  after: SettingsRow,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const changedBefore: Record<string, unknown> = {};
  const changedAfter: Record<string, unknown> = {};
  const keys = Object.keys(after) as (keyof SettingsRow)[];
  for (const key of keys) {
    if (key === 'updatedAt') continue;
    const a = before[key];
    const b = after[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      changedBefore[key] = a;
      changedAfter[key] = b;
    }
  }
  return { before: changedBefore, after: changedAfter };
}
