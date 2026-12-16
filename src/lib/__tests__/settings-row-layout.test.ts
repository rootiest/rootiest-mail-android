import { describe, it, expect } from 'vitest';
import { controlGoesUnder } from '../settings-row-layout';

describe('controlGoesUnder', () => {
  it('moves the control under a narrow column, also one squeezed to nothing', () => {
    expect(controlGoesUnder({ width: 139, height: 60 })).toBe(true);
    expect(controlGoesUnder({ width: 0, height: 900 })).toBe(true);
  });

  it('leaves a wide column, and one in a closed tab, as it is', () => {
    expect(controlGoesUnder({ width: 140, height: 40 })).toBe(false);
    expect(controlGoesUnder({ width: 0, height: 0 })).toBe(false);
  });
});
