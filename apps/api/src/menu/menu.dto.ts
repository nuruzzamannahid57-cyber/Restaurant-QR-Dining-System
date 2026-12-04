import { z } from 'zod';

const clock = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:mm.')
  .nullable()
  .optional();

const money = z
  .string()
  .regex(/^\d{1,7}\.\d{2}$/, 'Prices are decimal strings with two places, e.g. "250.00".');

export const createCategorySchema = z
  .object({
    nameEn: z.string().trim().min(1).max(60),
    nameBn: z.string().trim().min(1).max(60),
    descriptionEn: z.string().trim().max(300).nullable().optional(),
    descriptionBn: z.string().trim().max(300).nullable().optional(),
    imageUrl: z.string().url().max(500).nullable().optional(),
    sortOrder: z.number().int().min(0).max(999).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const updateCategorySchema = createCategorySchema.partial().strict();

export const createItemSchema = z
  .object({
    categoryId: z.string().uuid(),
    nameEn: z.string().trim().min(1).max(80),
    nameBn: z.string().trim().min(1).max(80),
    descriptionEn: z.string().trim().max(500).nullable().optional(),
    descriptionBn: z.string().trim().max(500).nullable().optional(),
    price: money,
    imageUrl: z.string().url().max(500).nullable().optional(),
    prepTimeMinutes: z.number().int().min(1).max(180).optional(),
    station: z.enum(['MAIN', 'GRILL', 'FRY', 'BEVERAGE', 'DESSERT']).optional(),
    isVeg: z.boolean().optional(),
    isAvailable: z.boolean().optional(),
    availableFrom: clock,
    availableTo: clock,
    sortOrder: z.number().int().min(0).max(999).optional(),
    spicyOptions: z
      .array(
        z
          .object({
            nameEn: z.string().trim().min(1).max(30),
            nameBn: z.string().trim().min(1).max(30),
            sortOrder: z.number().int().min(0).max(50).optional(),
            isDefault: z.boolean().optional(),
          })
          .strict(),
      )
      .max(10)
      .optional(),
  })
  .strict();

export const updateItemSchema = z
  .object({
    nameEn: z.string().trim().min(1).max(80).optional(),
    nameBn: z.string().trim().min(1).max(80).optional(),
    descriptionEn: z.string().trim().max(500).nullable().optional(),
    descriptionBn: z.string().trim().max(500).nullable().optional(),
    price: money.optional(),
    imageUrl: z.string().url().max(500).nullable().optional(),
    prepTimeMinutes: z.number().int().min(1).max(180).optional(),
    station: z.enum(['MAIN', 'GRILL', 'FRY', 'BEVERAGE', 'DESSERT']).optional(),
    isVeg: z.boolean().optional(),
    isAvailable: z.boolean().optional(),
    isActive: z.boolean().optional(),
    availableFrom: clock,
    availableTo: clock,
    sortOrder: z.number().int().min(0).max(999).optional(),
  })
  .strict();

export const bulkAvailabilitySchema = z
  .object({
    itemIds: z.array(z.string().uuid()).min(1).max(200),
    isAvailable: z.boolean(),
  })
  .strict();

export const createAddOnSchema = z
  .object({
    nameEn: z.string().trim().min(1).max(40),
    nameBn: z.string().trim().min(1).max(40),
    price: money,
    isAvailable: z.boolean().optional(),
  })
  .strict();

export const updateAddOnSchema = createAddOnSchema
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .strict();

export const linkAddOnSchema = z.object({ addOnId: z.string().uuid() }).strict();

export type CreateCategoryBody = z.infer<typeof createCategorySchema>;
export type UpdateCategoryBody = z.infer<typeof updateCategorySchema>;
export type CreateItemBody = z.infer<typeof createItemSchema>;
export type UpdateItemBody = z.infer<typeof updateItemSchema>;
export type BulkAvailabilityBody = z.infer<typeof bulkAvailabilitySchema>;
export type CreateAddOnBody = z.infer<typeof createAddOnSchema>;
export type UpdateAddOnBody = z.infer<typeof updateAddOnSchema>;
