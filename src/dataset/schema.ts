import { z } from 'zod';

export const restaurantRowSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  rating: z.number().finite().min(0).max(5),
  open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

export const dishRowSchema = z.object({
  id: z.string().min(1),
  restaurant_id: z.string().min(1),
  name: z.string().min(1),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().finite().min(0).max(5),
});

export const intentsSchema = z.array(
  z.object({
    id: z.number().int().positive(),
    profile: z.object({
      diet: z.string(),
      allergens: z.array(z.string()),
      city: z.string(),
      budget: z.number().int().optional(),
    }),
    text: z.string().min(1),
    expect: z.record(z.string(), z.unknown()),
  }),
);

export type RestaurantRow = z.infer<typeof restaurantRowSchema>;
export type DishRow = z.infer<typeof dishRowSchema>;
