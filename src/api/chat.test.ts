import { describe, expect, it } from 'vitest';
import { isExplicitOrderAffirmative } from './chat.js';

describe('Genie confirmation language', () => {
  it('accepts a small explicit confirmation allowlist', () => {
    expect(isExplicitOrderAffirmative('yes')).toBe(true);
    expect(isExplicitOrderAffirmative('Yes, place the order!')).toBe(true);
    expect(isExplicitOrderAffirmative('go ahead')).toBe(true);
  });

  it('does not treat ambiguous or qualified replies as an order approval', () => {
    expect(isExplicitOrderAffirmative('yes, but change the dish')).toBe(false);
    expect(isExplicitOrderAffirmative('sounds good')).toBe(false);
    expect(isExplicitOrderAffirmative('not yet')).toBe(false);
    expect(isExplicitOrderAffirmative('')).toBe(false);
  });
});
