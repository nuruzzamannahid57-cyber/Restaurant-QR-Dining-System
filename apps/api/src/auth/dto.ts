import { z } from 'zod';

/** Request bodies for the auth endpoints. Every schema is `.strict()`. */

export const loginSchema = z
  .object({
    email: z.email().max(254),
    // Not the policy check: a login must not reveal the password rules, and must
    // not reject an old password that predates a policy change.
    password: z.string().min(1).max(128),
  })
  .strict();

export type LoginBody = z.infer<typeof loginSchema>;

export const mfaVerifySchema = z
  .object({
    challengeId: z.string().min(32).max(4096),
    // Six-digit TOTP, or a 12-character recovery code (with optional dashes).
    code: z
      .string()
      .min(6)
      .max(20)
      .regex(
        /^(\d{6}|[A-Za-z2-9]{4}-?[A-Za-z2-9]{4}-?[A-Za-z2-9]{4})$/,
        'Expected a 6-digit code or a recovery code',
      ),
  })
  .strict();

export type MfaVerifyBody = z.infer<typeof mfaVerifySchema>;

export const mfaConfirmSchema = z
  .object({ code: z.string().regex(/^\d{6}$/, 'Expected a 6-digit code') })
  .strict();

export type MfaConfirmBody = z.infer<typeof mfaConfirmSchema>;

export const stepUpPurposeSchema = z.enum([
  'MENU_WRITE',
  'REFUND',
  'DISCOUNT',
  'USER_MANAGEMENT',
  'TOKEN_ROTATION',
  'SETTINGS',
  'CASH_CONFIRM',
  'AUDIT_EXPORT',
  'ANALYTICS_EXPORT',
]);

export const stepUpSchema = z
  .object({
    password: z.string().min(1).max(128),
    totp: z
      .string()
      .regex(/^\d{6}$/)
      .nullish(),
    purpose: stepUpPurposeSchema,
  })
  .strict();

export type StepUpBody = z.infer<typeof stepUpSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: z.string().min(8).max(128),
  })
  .strict();

export type ChangePasswordBody = z.infer<typeof changePasswordSchema>;
