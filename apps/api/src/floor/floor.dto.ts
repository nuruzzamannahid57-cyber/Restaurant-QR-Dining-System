import { z } from 'zod';

/** Table number is a small positive integer; the label is what guests see. */
export const createTableSchema = z
  .object({
    number: z.number().int().min(1).max(999),
    label: z.string().trim().min(1).max(40).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const updateTableSchema = z
  .object({
    label: z.string().trim().min(1).max(40).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const activateSchema = z
  .object({
    pin: z.string().regex(/^\d{6}$/, 'The seating PIN is six digits.'),
    /** Optional opaque device id the app keeps in local storage. */
    deviceFingerprint: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

export const seatingRequestSchema = z
  .object({
    partySize: z.number().int().min(1).max(40).optional(),
    note: z.string().trim().max(200).optional(),
    deviceFingerprint: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

export const tableIdSchema = z.string().uuid();

export type CreateTableBody = z.infer<typeof createTableSchema>;
export type UpdateTableBody = z.infer<typeof updateTableSchema>;
export type ActivateBody = z.infer<typeof activateSchema>;
export type SeatingRequestBody = z.infer<typeof seatingRequestSchema>;
