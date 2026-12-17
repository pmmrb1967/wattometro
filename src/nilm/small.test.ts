// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { Cycle } from './cycles';
import { inTheNight, isOwnPower, isSmallGroup, splitSmall } from './small';
import type { CycleGroup } from './summary';

// 2026-12-16 00:00 in Lisbon (UTC+0 in winter).
const MIDNIGHT = Date.UTC(2026, 11, 16) / 1000;

const cycle = (start: number, powerW: number, energyWh: number) =>
  ({ start, end: start + 60, powerW, powerW230: powerW, energyWh }) as unknown as Cycle;

function group(powerW: number, cycles: Cycle[]): CycleGroup {
  return {
    powerW,
    count: cycles.length,
    durationS: 60,
    energyWh: cycles.reduce((sum, item) => sum + item.energyWh, 0),
    statesW: [powerW],
    pulsing: false,
    heats: null,
    cycles,
  };
}

describe('isSmallGroup', () => {
  it('is under 50 W', () => {
    expect(isSmallGroup({ powerW: 49 })).toBe(true);
    expect(isSmallGroup({ powerW: 50 })).toBe(false);
    expect(isSmallGroup({ powerW: -40 })).toBe(true);
  });
});

describe('isOwnPower', () => {
  it('is a group named after an appliance of about its power, not a piece of a bigger one', () => {
    expect(isOwnPower({ powerW: 33 }, { powerW: 40 })).toBe(true);
    expect(isOwnPower({ powerW: 33 }, { powerW: 1194 })).toBe(false);
    expect(isOwnPower({ powerW: 33 }, null)).toBe(false);
  });
});

describe('inTheNight', () => {
  it('is from midnight to 7 h in Lisbon', () => {
    expect(inTheNight(MIDNIGHT)).toBe(true);
    expect(inTheNight(MIDNIGHT + 7 * 3600 - 1)).toBe(true);
    expect(inTheNight(MIDNIGHT + 7 * 3600)).toBe(false);
    expect(inTheNight(MIDNIGHT - 1)).toBe(false);
  });
});

describe('splitSmall', () => {
  const at3 = cycle(MIDNIGHT + 3 * 3600, 33, 1);
  const at4 = cycle(MIDNIGHT + 4 * 3600, 37, 2);
  const at12 = cycle(MIDNIGHT + 12 * 3600, 33, 1);
  const at13 = cycle(MIDNIGHT + 13 * 3600, 1200, 20);
  const g33 = group(33, [at3, at12]);
  const g37 = group(37, [at4]);
  const g1200 = group(1200, [at13]);

  it('puts the small unnamed groups together, their uses in time order', () => {
    const items = [{ group: g1200 }, { group: g37 }, { group: g33 }];
    const { rest, small } = splitSmall(items, () => false);
    expect(rest.map((item) => item.group)).toEqual([g1200]);
    expect(small?.groups).toEqual([g33, g37]);
    expect(small?.cycles.map((item) => item.start)).toEqual([at3.start, at4.start, at12.start]);
    expect(small?.energyWh).toBe(4);
    expect(small?.night).toBe(2);
  });

  it('keeps a named small group on its own', () => {
    const { rest, small } = splitSmall([{ group: g33 }, { group: g37 }], (item) => item === g37);
    expect(rest.map((item) => item.group)).toEqual([g37]);
    expect(small?.groups).toEqual([g33]);
  });

  it('is null with no small group', () => {
    expect(splitSmall([{ group: g1200 }], () => false).small).toBeNull();
  });
});
