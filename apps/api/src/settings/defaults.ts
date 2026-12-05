import { SettingsRow } from '../database/db.types';

/**
 * Defaults for the singleton settings row (id = 1). Mirrors the `@default(...)`
 * values in the Prisma schema; the two are asserted against each other in
 * `settings/defaults.spec.ts` so a schema change cannot silently diverge from
 * what a fresh install actually runs with.
 */
export function defaultSettings(overrides: Partial<SettingsRow> = {}): SettingsRow {
  return {
    id: 1,
    nameEn: 'BhojonDine',
    nameBn: 'ভোজনডাইন',
    addressEn: null,
    addressBn: null,
    phone: null,
    email: null,
    logoUrl: null,
    currency: 'BDT',
    vatPercent: '0.00',
    serviceChargePercent: '0.00',
    wifiSsid: null,
    wifiPassword: null,
    wifiSecurity: 'WPA',
    wifiHidden: false,
    gamesEnabled: true,
    gamePrizesEnabled: false,
    gamePrizeWinsPerDay: 1,
    gamePrizeDiscountType: 'PERCENT',
    gamePrizeDiscountValue: '10.00',
    reviewsAutoPublish: true,
    sessionTtlMinutes: 240,
    bookingAutoReleaseMinutes: 15,
    kitchenParallelSlots: 3,
    allowStaffOpenTable: true,
    allowGuestPinActivation: true,
    pinTtlMinutes: 15,
    seatingRequestCooldownSeconds: 120,
    seatingRequestTtlMinutes: 10,
    seatingRequestIpStrikeLimit: 3,
    seatingRequestIpBlockMinutes: 60,
    venueIpRanges: [],
    trustedProxyHops: 1,
    activationMaxAttemptsPerIp: 10,
    activationTableLockMinutes: 5,
    activationBackoffBaseSeconds: 2,
    mfaEnrolmentGraceHours: 72,
    largeCashMfaThreshold: '5000.00',
    dualControlRefundThreshold: '2000.00',
    maxPaymentAttemptsPerSession: 5,
    verifiedDomain: null,
    allowedPaymentHosts: [],
    adminIpAllowlist: [],
    sessionRetentionDays: 90,
    billEmailRetentionDays: 365,
    cashTimeoutMinutes: 10,
    stationCapacity: null,
    prepWindowDays: 14,
    updatedAt: new Date(0),
    ...overrides,
  };
}
