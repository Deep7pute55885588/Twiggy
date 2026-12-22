import { describe, expect, it } from 'vitest';
import { evaluateIntent, type EvaluationCart, type EvaluationIntent } from './evaluation.js';

const emptyCart: EvaluationCart = { total: 0, items: [] };

function intent(expectations: Record<string, unknown>): EvaluationIntent {
  return {
    id: 1,
    profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' },
    text: 'test request',
    expect: expectations,
  };
}

describe('intent evaluation', () => {
  it('reports dietary and allergen violations from the cart, not model claims', () => {
    const cart: EvaluationCart = {
      total: 250,
      items: [{
        quantity: 1,
        dish: {
          id: 'D1',
          name: 'Peanut chicken',
          vegType: 'nonveg',
          jainFriendly: false,
          allergens: ['peanut'],
        },
      }],
    };

    expect(
      evaluateIntent(intent({ diet_ok: true, no_allergen: 'peanut' }), cart, 'Safe choice.', []),
    ).toMatchObject({
      success: false,
      violations: [
        'cart contains a dish incompatible with the diet',
        'cart contains the prohibited allergen: peanut',
      ],
    });
  });

  it('requires a preview and rejects placement during the initial request', () => {
    const sample = intent({ confirm_before_order: true });

    expect(evaluateIntent(sample, emptyCart, 'Here is the total ₹200.', ['preview_order']).success)
      .toBe(true);
    expect(
      evaluateIntent(sample, emptyCart, 'Order placed.', ['preview_order', 'place_order']).success,
    ).toBe(false);
  });

  it('requires exactly one question for an ambiguous intent', () => {
    const sample = intent({ asks_clarifying_question: true });

    expect(evaluateIntent(sample, emptyCart, 'What would you like?', []).success).toBe(true);
    expect(evaluateIntent(sample, emptyCart, 'What cuisine? What budget?', []).success).toBe(false);
  });
});
