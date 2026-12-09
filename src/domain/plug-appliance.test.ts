// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  appliancePowers,
  fitsAppliance,
  judgePlug,
  plugUsesOf,
  type PlugMinute,
} from './plug-appliance';

const T = 1_792_000_000 - (1_792_000_000 % 60);

/** Minutes from T: [peak, avg] each. */
const minutes = (values: [number, number][]): PlugMinute[] =>
  values.map(([peakW, avgW], index) => ({ ts: T + 60 * index, peakW, avgW }));

const heater = [
  { label: 'Aquecedor 1R', powerW: 615, statesW: [621] },
  { label: 'Aquecedor 2R', powerW: 1440, statesW: [1453] },
  { label: 'Chaleira', powerW: 1398, statesW: [1337] },
];

describe('plug uses', () => {
  it('joins a thermostat cycling into one use, and leaves standby and short starts out', () => {
    const uses = plugUsesOf(
      minutes([
        [2, 1],
        [1440, 1440],
        [1440, 700],
        [0, 0], // a pause of the thermostat
        [1435, 900],
        [1440, 1440],
        [2, 1],
        [2, 1],
        [2, 1],
        [2, 1],
        [2, 1],
        [1500, 1500], // one minute: not judged
      ]),
    );
    expect(uses).toEqual([{ start: T + 60, end: T + 6 * 60, powerW: 1440 }]);
  });

  it('starts another use when the power changes level', () => {
    const uses = plugUsesOf(
      minutes([
        [1440, 1440],
        [1440, 1440],
        [1440, 1440],
        [0, 0],
        [2010, 2010],
        [2010, 2010],
        [2010, 2010],
      ]),
    );
    expect(uses.map((use) => use.powerW)).toEqual([1440, 2010]);
  });
});

describe('the appliance on a plug', () => {
  const own = appliancePowers(['aquecedor 1r', 'Aquecedor 2R '], heater);

  it('takes the powers of the named appliances only', () => {
    expect(own).toEqual([615, 621, 1440, 1453]);
    expect(fitsAppliance(1425, own)).toBe(true);
    // The plug's own voltage: 1440 W at 230 V reads ~1380 W at 225 V.
    expect(fitsAppliance(1380, own)).toBe(true);
    expect(fitsAppliance(2010, own)).toBe(false);
  });

  it('says another appliance was plugged in when the latest use fits none', () => {
    const airfryer = minutes([
      [1440, 1440],
      [1440, 1440],
      [1440, 1440],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [2010, 2010],
      [2020, 1200],
      [2015, 900],
    ]);
    expect(judgePlug(airfryer, own)).toEqual({ kind: 'other', since: T + 8 * 60, powerW: 2015 });
  });

  it('says the appliance is back when the latest use fits it', () => {
    expect(
      judgePlug(
        minutes([
          [620, 620],
          [618, 618],
          [622, 400],
        ]),
        own,
      ),
    ).toEqual({ kind: 'own', at: T });
  });

  it("says nothing without a use, or without the appliance's powers", () => {
    expect(judgePlug(minutes([[2, 1]]), own)).toEqual({ kind: 'none' });
    expect(
      judgePlug(
        minutes([
          [2010, 2010],
          [2010, 2010],
          [2010, 2010],
        ]),
        [],
      ),
    ).toEqual({ kind: 'none' });
  });
});
