import { z } from 'zod';
import { ROLES } from '@qrdining/shared';

export const staffRoleSchema = z.enum(ROLES);

export const createUserSchema = z
  .object({
    email: z
      .email()
      .max(254)
      .transform((value) => value.trim().toLowerCase()),
    name: z.string().min(1).max(120),
    phone: z
      .string()
      .regex(/^\+?[0-9][0-9 -]{6,19}$/)
      .nullish(),
    role: staffRoleSchema,
    password: z.string().min(8).max(128),
  })
  .strict();

export type CreateUserBody = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    phone: z
      .string()
      .regex(/^\+?[0-9][0-9 -]{6,19}$/)
      .nullish()
      .optional(),
    role: staffRoleSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    error: 'Provide at least one field to update',
  });

export type UpdateUserBody = z.infer<typeof updateUserSchema>;

export const listUsersQuerySchema = z
  .object({
    role: staffRoleSchema.optional(),
    search: z.string().min(1).max(120).optional(),
    cursor: z.string().max(200).optional(),
    limit: z.string().optional(),
  })
  .strict();

export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

export const resetUserPasswordSchema = z
  .object({ newPassword: z.string().min(8).max(128) })
  .strict();

export type ResetUserPasswordBody = z.infer<typeof resetUserPasswordSchema>;
