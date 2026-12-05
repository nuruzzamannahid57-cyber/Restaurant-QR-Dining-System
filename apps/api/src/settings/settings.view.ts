import { SettingsRow } from '../database/db.types';

/** The settings document exactly as `openapi.yaml → Settings` describes it. */
export interface SettingsView {
  name: { en: string; bn: string };
  address: { en: string | null; bn: string | null };
  phone: string | null;
  email: string | null;
  logoUrl: string | null;
  currency: string;
  vatPercent: number;
  serviceChargePercent: number;
  wifiSsid: string | null;
  wifiPassword: string | null;
  wifiSecurity: string;
  wifiHidden: boolean;
  gamesEnabled: boolean;
  gamePrizesEnabled: boolean;
  gamePrizeWinsPerDay: number;
  gamePrizeDiscountType: 'PERCENT' | 'FLAT';
  gamePrizeDiscountValue: string;
  gamePrizeMinBillAmount: string;
  gamePrizeMaxDiscountAmount: string;
  gamePrizeDailyBudgetCount: number;
  gamePrizeDailyBudgetAmount: string;
  gamePrizeBudgetAlertPercent: number;
  reviewsAutoPublish: boolean;
  sessionTtlMinutes: number;
  bookingAutoReleaseMinutes: number;
  kitchenParallelSlots: number;
  allowStaffOpenTable: boolean;
  allowGuestPinActivation: boolean;
  pinTtlMinutes: number;
  seatingRequestCooldownSeconds: number;
  seatingRequestTtlMinutes: number;
  seatingRequestIpStrikeLimit: number;
  seatingRequestIpBlockMinutes: number;
  venueIpRanges: string[];
  trustedProxyHops: number;
  activationMaxAttemptsPerIp: number;
  activationTableLockMinutes: number;
  activationBackoffBaseSeconds: number;
  mfaEnrolmentGraceHours: number;
  cashTimeoutMinutes: number;
  largeCashMfaThreshold: string;
  dualControlRefundThreshold: string;
  maxPaymentAttemptsPerSession: number;
  verifiedDomain: string | null;
  allowedPaymentHosts: string[];
  adminIpAllowlist: string[];
  sessionRetentionDays: number;
  billEmailRetentionDays: number;
  prepWindowDays: number;
  updatedAt: string;
}

export function toSettingsView(row: SettingsRow): SettingsView {
  return {
    name: { en: row.nameEn, bn: row.nameBn },
    address: { en: row.addressEn, bn: row.addressBn },
    phone: row.phone,
    email: row.email,
    logoUrl: row.logoUrl,
    currency: row.currency,
    // A *rate*, not an amount: the settings screen needs a number to edit, and it
    // is never used in arithmetic on money. The lint rule that bans Number() on
    // money fields is disabled here on purpose, with this comment as the reason.
    // eslint-disable-next-line no-restricted-syntax
    vatPercent: Number(row.vatPercent),
    // eslint-disable-next-line no-restricted-syntax
    serviceChargePercent: Number(row.serviceChargePercent),
    wifiSsid: row.wifiSsid,
    wifiPassword: row.wifiPassword,
    wifiSecurity: row.wifiSecurity,
    wifiHidden: row.wifiHidden,
    gamesEnabled: row.gamesEnabled,
    gamePrizesEnabled: row.gamePrizesEnabled,
    gamePrizeWinsPerDay: row.gamePrizeWinsPerDay,
    gamePrizeDiscountType: row.gamePrizeDiscountType,
    gamePrizeDiscountValue: row.gamePrizeDiscountValue,
    gamePrizeMinBillAmount: row.gamePrizeMinBillAmount,
    gamePrizeMaxDiscountAmount: row.gamePrizeMaxDiscountAmount,
    gamePrizeDailyBudgetCount: row.gamePrizeDailyBudgetCount,
    gamePrizeDailyBudgetAmount: row.gamePrizeDailyBudgetAmount,
    gamePrizeBudgetAlertPercent: row.gamePrizeBudgetAlertPercent,
    reviewsAutoPublish: row.reviewsAutoPublish,
    sessionTtlMinutes: row.sessionTtlMinutes,
    bookingAutoReleaseMinutes: row.bookingAutoReleaseMinutes,
    kitchenParallelSlots: row.kitchenParallelSlots,
    allowStaffOpenTable: row.allowStaffOpenTable,
    allowGuestPinActivation: row.allowGuestPinActivation,
    pinTtlMinutes: row.pinTtlMinutes,
    seatingRequestCooldownSeconds: row.seatingRequestCooldownSeconds,
    seatingRequestTtlMinutes: row.seatingRequestTtlMinutes,
    seatingRequestIpStrikeLimit: row.seatingRequestIpStrikeLimit,
    seatingRequestIpBlockMinutes: row.seatingRequestIpBlockMinutes,
    venueIpRanges: [...row.venueIpRanges],
    trustedProxyHops: row.trustedProxyHops,
    activationMaxAttemptsPerIp: row.activationMaxAttemptsPerIp,
    activationTableLockMinutes: row.activationTableLockMinutes,
    activationBackoffBaseSeconds: row.activationBackoffBaseSeconds,
    mfaEnrolmentGraceHours: row.mfaEnrolmentGraceHours,
    cashTimeoutMinutes: row.cashTimeoutMinutes,
    largeCashMfaThreshold: row.largeCashMfaThreshold,
    dualControlRefundThreshold: row.dualControlRefundThreshold,
    maxPaymentAttemptsPerSession: row.maxPaymentAttemptsPerSession,
    verifiedDomain: row.verifiedDomain,
    allowedPaymentHosts: [...row.allowedPaymentHosts],
    adminIpAllowlist: [...row.adminIpAllowlist],
    sessionRetentionDays: row.sessionRetentionDays,
    billEmailRetentionDays: row.billEmailRetentionDays,
    prepWindowDays: row.prepWindowDays,
    updatedAt: row.updatedAt.toISOString(),
  };
}
