// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { askBeforeOff } from './plug-switch';

describe('askBeforeOff', () => {
  it('asks only for a plug not to interrupt that draws power now', () => {
    expect(askBeforeOff({ keepOn: true, lastPowerW: 1500 })).toBe(true);
    expect(askBeforeOff({ keepOn: true, lastPowerW: 30 })).toBe(true);
    // 13/12/2026: the kitchen's plug, empty, asked "tem ligado um aparelho".
    expect(askBeforeOff({ keepOn: true, lastPowerW: 0 })).toBe(false);
    expect(askBeforeOff({ keepOn: true, lastPowerW: null })).toBe(false);
    expect(askBeforeOff({ keepOn: false, lastPowerW: 1500 })).toBe(false);
  });
});
