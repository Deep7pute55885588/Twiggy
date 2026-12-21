import { z } from 'zod';

export const diets = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export const cities = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune',
] as const;

export const dietSchema = z.enum(diets);
export const citySchema = z.enum(cities);

const allergensSchema = z.array(z.string().trim().min(1).max(64)).max(32);

export const evalTokenSchema = z.object({
  diet: dietSchema,
  allergens: allergensSchema,
  city: citySchema,
  budget: z.number().int().min(0).max(100_000).optional(),
});

export const signUpSchema = evalTokenSchema.extend({
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(256),
  address: z.string().trim().min(1).max(500),
});

export const profileUpdateSchema = z
  .object({
    diet: dietSchema.optional(),
    allergens: allergensSchema.optional(),
    city: citySchema.optional(),
    address: z.string().trim().min(1).max(500).optional(),
    budget: z.number().int().min(0).max(100_000).nullable().optional(),
  })
  .refine((profile) => Object.keys(profile).length > 0);

export const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(256),
});

export type EvalTokenInput = z.infer<typeof evalTokenSchema>;
export type SignUpInput = z.infer<typeof signUpSchema>;

export const cityCoordinates: Record<(typeof cities)[number], { latitude: number; longitude: number }> = {
  Bengaluru: { latitude: 12.9716, longitude: 77.5946 },
  Mumbai: { latitude: 19.076, longitude: 72.8777 },
  Delhi: { latitude: 28.6139, longitude: 77.209 },
  Hyderabad: { latitude: 17.385, longitude: 78.4867 },
  Chennai: { latitude: 13.0827, longitude: 80.2707 },
  Pune: { latitude: 18.5204, longitude: 73.8567 },
};
