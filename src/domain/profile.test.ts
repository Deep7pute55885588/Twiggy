import { describe, expect, it } from 'vitest';
import { evalTokenSchema, profileUpdateSchema } from './profile.js';

describe('eval token profile', () => {
  it('accepts each diet in the required contract and optional budget', () => {
    for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg']) {
      expect(
        evalTokenSchema.safeParse({
          diet,
          allergens: ['peanut'],
          city: 'Bengaluru',
          budget: 500,
        }).success,
      ).toBe(true);
    }
  });

  it('rejects unknown cities, diets, and invalid budgets', () => {
    const profile = { diet: 'vegan', allergens: [], city: 'Mars', budget: -1 };
    expect(evalTokenSchema.safeParse(profile).success).toBe(false);
  });

  it('does not require a budget in the eval-token contract', () => {
    expect(
      evalTokenSchema.safeParse({
        diet: 'veg',
        allergens: [],
        city: 'Pune',
      }).success,
    ).toBe(true);
  });

  it('accepts clearing a budget and rejects empty profile updates', () => {
    expect(profileUpdateSchema.safeParse({ budget: null }).success).toBe(true);
    expect(profileUpdateSchema.safeParse({}).success).toBe(false);
  });
});
