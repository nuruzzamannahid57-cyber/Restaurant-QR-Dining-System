import { z } from 'zod';

/**
 * Settings PATCH body. Every field is optional and every field is bounded: this
 * endpoint can change money (VAT, service charge, thresholds), the guest WiFi
 * password, retention windows and abuse limits, so "any number the admin can
 * type" is not good enough.
 */
export const settingsPatchSchema = z
  .object({
    name: z
      .object({ en: z.string().min(1).max(200), bn: z.string().min(1).max(200).optional() })
      .strict()
      .optional(),
    address: z
      .object({
        en: z.string().max(300).nullish(),
        bn: z.string().max(300).nullish(),
      })
      .strict()
      .optional(),
    phone: z.string().min(6).max(32).nullish(),
    email: z.string().email().max(254).nullish(),
    logoUrl: z.string().url().max(500).nullish(),
    currency: z.literal('BDT').optional(),
    wifiHidden: z.boolean().optional(),
    reviewsAutoPublish: z.boolean().optional(),
    sessionTtlMinutes: z.number().int().min(30).max(1440).optional(),
    bookingAutoReleaseMinutes: z.number().int().min(1).max(180).optional(),
    kitchenParallelSlots: z.number().int().min(1).max(20).optional(),
    activationMaxAttemptsPerIp: z.number().int().min(1).max(50).optional(),
    activationTableLockMinutes: z.number().int().min(1).max(60).optional(),
    activationBackoffBaseSeconds: z.number().int().min(1).max(60).optional(),
    prepWindowDays: z.number().int().min(1).max(90).optional(),
    vatPercent: z.number().min(0).max(30).optional(),
    serviceChargePercent: z.number().min(0).max(30).optional(),
    wifiSsid: z.string().max(64).nullish(),
    wifiPassword: z.string().max(128).nullish(),
    wifiSecurity: z.enum(['WPA', 'WPA2', 'WPA3', 'OPEN']).optional(),
    gamesEnabled: z.boolean().optional(),
    gamePrizesEnabled: z.boolean().optional(),
    gamePrizeWinsPerDay: z.number().int().min(0).max(10).optional(),
    gamePrizeDiscountType: z.enum(['PERCENT', 'FLAT']).optional(),
    gamePrizeDiscountValue: z.number().min(0).max(100_000).optional(),
    gamePrizeMinBillAmount: z.number().min(0).max(1_000_000).optional(),
    gamePrizeMaxDiscountAmount: z.number().min(0).max(1_000_000).optional(),
    gamePrizeDailyBudgetCount: z.number().int().min(0).max(1000).optional(),
    gamePrizeDailyBudgetAmount: z.number().min(0).max(10_000_000).optional(),
    gamePrizeBudgetAlertPercent: z.number().int().min(1).max(100).optional(),
    allowStaffOpenTable: z.boolean().optional(),
    allowGuestPinActivation: z.boolean().optional(),
    pinTtlMinutes: z.number().int().min(5).max(60).optional(),
    seatingRequestCooldownSeconds: z.number().int().min(30).max(600).optional(),
    seatingRequestTtlMinutes: z.number().int().min(2).max(30).optional(),
    seatingRequestIpStrikeLimit: z.number().int().min(1).max(20).optional(),
    seatingRequestIpBlockMinutes: z.number().int().min(0).max(1440).optional(),
    venueIpRanges: z.array(z.string().min(3).max(64)).max(50).optional(),
    trustedProxyHops: z.number().int().min(0).max(5).optional(),
    mfaEnrolmentGraceHours: z.number().int().min(0).max(168).optional(),
    cashTimeoutMinutes: z.number().int().min(2).max(60).optional(),
    largeCashMfaThreshold: z.number().min(0).max(1_000_000).optional(),
    dualControlRefundThreshold: z.number().min(0).max(1_000_000).optional(),
    maxPaymentAttemptsPerSession: z.number().int().min(1).max(20).optional(),
    verifiedDomain: z.string().max(253).nullish(),
    allowedPaymentHosts: z.array(z.string().max(253)).max(20).optional(),
    adminIpAllowlist: z.array(z.string().max(64)).max(50).optional(),
    sessionRetentionDays: z.number().int().min(7).max(3650).optional(),
    billEmailRetentionDays: z.number().int().min(30).max(3650).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { error: 'Provide at least one setting' });

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;
