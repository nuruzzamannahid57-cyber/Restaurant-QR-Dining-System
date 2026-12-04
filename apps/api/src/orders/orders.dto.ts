import { z } from 'zod';

const orderItemSchema = z
  .object({
    menuItemId: z.string().uuid(),
    quantity: z.number().int().min(1).max(20),
    spicyOptionId: z.string().uuid().nullable().optional(),
    specialNote: z.string().trim().max(200).nullable().optional(),
    addOnIds: z.array(z.string().uuid()).max(5).optional(),
  })
  .strict();

export const createOrderSchema = z
  .object({
    items: z.array(orderItemSchema).min(1).max(30),
    notes: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export const orderStatusSchema = z
  .object({
    status: z.enum(['ACCEPTED', 'COOKING', 'READY', 'SERVED', 'CANCELLED']),
    reason: z.string().trim().min(3).max(200).optional(),
  })
  .strict();

export const orderItemStatusSchema = z
  .object({
    status: z.enum(['ACCEPTED', 'COOKING', 'READY', 'SERVED', 'CANCELLED']),
    reason: z.string().trim().min(3).max(200).optional(),
  })
  .strict();

export const adjustEtaSchema = z
  .object({
    estimatedMinutes: z.number().int().min(1).max(240),
    note: z.string().trim().max(200).optional(),
  })
  .strict();

export const waiterCallSchema = z
  .object({
    reason: z.enum(['ASSISTANCE', 'WATER', 'CUTLERY', 'BILL', 'OTHER']),
    note: z.string().trim().max(200).optional(),
  })
  .strict();

export type CreateOrderBody = z.infer<typeof createOrderSchema>;
export type OrderStatusBody = z.infer<typeof orderStatusSchema>;
export type OrderItemStatusBody = z.infer<typeof orderItemStatusSchema>;
export type AdjustEtaBody = z.infer<typeof adjustEtaSchema>;
export type WaiterCallBody = z.infer<typeof waiterCallSchema>;
