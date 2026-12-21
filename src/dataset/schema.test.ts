import { describe, expect, it } from 'vitest';
import { dishRowSchema } from './schema.js';

describe('dish dataset schema', () => {
  it('accepts a source dish with zero spice while preserving other dataset bounds', () => {
    const dish = {
      id: 'D0001',
      restaurant_id: 'R001',
      name: 'Test dish',
      veg_type: 'veg',
      jain_friendly: true,
      spice_level: 0,
      allergens: [],
      price: 100,
      prep_minutes: 10,
      rating: 4.2,
    };

    expect(dishRowSchema.safeParse(dish).success).toBe(true);
    expect(dishRowSchema.safeParse({ ...dish, spice_level: 6 }).success).toBe(false);
  });
});
