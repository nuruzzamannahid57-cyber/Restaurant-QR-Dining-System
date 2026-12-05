import { StaffRole } from '@qrdining/shared';

/**
 * Row shapes for the tables the foundation touches, mirroring
 * `apps/api/prisma/schema.prisma`. Decimal columns are carried as strings — the
 * API never lets money or a percentage become a binary float.
 */

export interface UserRow {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  phone: string | null;
  role: StaffRole;
  isActive: boolean;
  passwordChangedAt: Date;
  lastLoginAt: Date | null;
  failedLoginCount: number;
  lockedUntil: Date | null;
  mfaEnabled: boolean;
  mfaRequired: boolean;
  mfaSecretEncrypted: string | null;
  mfaEnrolledAt: Date | null;
  mfaLastUsedAt: Date | null;
  mfaLastUsedStep: number | null;
  mfaGraceEndsAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RefreshTokenRow {
  id: string;
  userId: string;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  revokedReason: string | null;
  userAgent: string | null;
  ip: string | null;
  deviceLabel: string | null;
  createdAt: Date;
}

export interface MfaRecoveryCodeRow {
  id: string;
  userId: string;
  codeHash: string;
  usedAt: Date | null;
  createdAt: Date;
}

export type AuditActorType = 'STAFF' | 'GUEST' | 'SYSTEM';

export interface AuditLogRow {
  id: string;
  seq: bigint;
  userId: string | null;
  actorType: AuditActorType;
  action: string;
  entity: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  metadata: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  prevHash: string | null;
  hash: string;
  createdAt: Date;
}

export interface SettingsRow {
  id: number;
  nameEn: string;
  nameBn: string;
  addressEn: string | null;
  addressBn: string | null;
  phone: string | null;
  email: string | null;
  logoUrl: string | null;
  currency: string;
  vatPercent: string;
  serviceChargePercent: string;
  wifiSsid: string | null;
  wifiPassword: string | null;
  wifiSecurity: string;
  wifiHidden: boolean;
  gamesEnabled: boolean;
  gamePrizesEnabled: boolean;
  gamePrizeWinsPerDay: number;
  gamePrizeDiscountType: 'PERCENT' | 'FLAT';
  /** A decimal money string: the coupon's value, in the same shape as every other amount. */
  gamePrizeDiscountValue: string;
  /** A coupon is only redeemable once the bill's subtotal reaches this. */
  gamePrizeMinBillAmount: string;
  /** Hard ceiling on one coupon's discount, in taka. */
  gamePrizeMaxDiscountAmount: string;
  /** Restaurant-wide daily prize budget: how many, and how much value. */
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
  largeCashMfaThreshold: string;
  dualControlRefundThreshold: string;
  maxPaymentAttemptsPerSession: number;
  verifiedDomain: string | null;
  allowedPaymentHosts: string[];
  adminIpAllowlist: string[];
  sessionRetentionDays: number;
  billEmailRetentionDays: number;
  cashTimeoutMinutes: number;
  stationCapacity: unknown;
  prepWindowDays: number;
  updatedAt: Date;
}

export type UserCreateData = Omit<UserRow, 'id' | 'createdAt' | 'updatedAt'>;
export type UserUpdateData = Partial<
  Pick<
    UserRow,
    | 'email'
    | 'passwordHash'
    | 'name'
    | 'phone'
    | 'role'
    | 'isActive'
    | 'passwordChangedAt'
    | 'lastLoginAt'
    | 'failedLoginCount'
    | 'lockedUntil'
    | 'mfaEnabled'
    | 'mfaRequired'
    | 'mfaSecretEncrypted'
    | 'mfaEnrolledAt'
    | 'mfaLastUsedAt'
    | 'mfaLastUsedStep'
    | 'mfaGraceEndsAt'
  >
>;

export type RefreshTokenCreateData = Omit<RefreshTokenRow, 'id' | 'createdAt'>;

export type AuditAppendData = Pick<
  AuditLogRow,
  | 'userId'
  | 'actorType'
  | 'action'
  | 'entity'
  | 'entityId'
  | 'before'
  | 'after'
  | 'metadata'
  | 'ip'
  | 'userAgent'
  | 'requestId'
  | 'prevHash'
  | 'hash'
  | 'createdAt'
>;
