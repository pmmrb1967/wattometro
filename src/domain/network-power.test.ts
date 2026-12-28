// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  appliedSocialUpdate,
  networkPowerMissing,
  networkPowerOn,
  socialUpdates,
} from './network-power';
import type { Tariff } from './tariff';

const social: Tariff = {
  id: 't1',
  validFrom: '2026-03-10',
  supplier: 'ACME',
  powerVa: 6900,
  option: 'simple',
  cycle: 'daily',
  periodsMap: 'pre-2027',
  fixedPerDay: 500_000,
  energy: { simple: 160_000 },
  energyDiscountBp: 200,
  socialEnergyPerKwh: 46_800,
  socialPowerPerDay: 216_600,
  socialFinancingPerKwh: 2_067,
  iecPerKwh: 0,
  cavPerMonth: 2_850_000,
  dgegPerMonth: 70_000,
  largeFamily: false,
};
const moved = {
  ...social,
  validFrom: '2027-01-01',
  socialEnergyPerKwh: 49_900,
  socialPowerPerDay: 220_100,
};

describe('networkPowerOn', () => {
  it('is the table in force; missing when the year has none', () => {
    expect(networkPowerOn('2026-12-31')?.validFrom).toBe('2026-01-01');
    expect(networkPowerOn('2027-01-01')?.validFrom).toBe('2027-01-01');
    expect(networkPowerOn('2025-12-31')).toBeNull();
    const until2026 = [networkPowerOn('2026-12-31')!];
    expect(networkPowerMissing('2026-12-31', until2026)).toBe(false);
    expect(networkPowerMissing('2027-01-01', until2026)).toBe(true);
  });
});

describe('socialUpdates', () => {
  it("moves ERSE's discounts to the new year, and nothing else", () => {
    expect(socialUpdates([social], '2026-12-31')).toEqual([]);
    expect(socialUpdates([social], '2027-01-01')).toEqual([moved]);
    // Opened late: still from 1 January.
    expect(socialUpdates([social], '2027-03-20')).toEqual([moved]);
  });

  it('leaves alone other discounts, no tarifa social, and a contract from that day', () => {
    expect(socialUpdates([{ ...social, socialPowerPerDay: 200_000 }], '2027-01-05')).toEqual([]);
    expect(
      socialUpdates([{ ...social, socialPowerPerDay: 0, socialEnergyPerKwh: 0 }], '2027-01-05'),
    ).toEqual([]);
    // Done already, or undone.
    expect(socialUpdates([social, { ...moved, id: 't2' }], '2027-01-05')).toEqual([]);
    const undone = { ...social, id: 't2', validFrom: '2027-01-01' };
    expect(socialUpdates([social, undone], '2027-01-05')).toEqual([]);
    expect(socialUpdates([], '2027-01-05')).toEqual([]);
  });

  it('goes through every table since the contract', () => {
    const [a, b] = [networkPowerOn('2026-06-01')!, networkPowerOn('2027-06-01')!];
    const c = { ...b, validFrom: '2028-01-01', socialDiscountPerKwh: 51_000 };
    expect(
      socialUpdates([social], '2028-02-01', [a, b, c]).map((item) => [
        item.validFrom,
        item.socialEnergyPerKwh,
      ]),
    ).toEqual([
      ['2027-01-01', 49_900],
      ['2028-01-01', 51_000],
    ]);
  });
});

describe('appliedSocialUpdate', () => {
  const after = { ...moved, id: 't2' };
  it('tells the update from a new contract or an undone one', () => {
    expect(appliedSocialUpdate([social, after], '2027-01-05')).toEqual({ before: social, after });
    expect(appliedSocialUpdate([social], '2027-01-05')).toBeNull();
    expect(
      appliedSocialUpdate([social, { ...after, fixedPerDay: 510_000 }], '2027-01-05'),
    ).toBeNull();
    const undone = { ...social, id: 't2', validFrom: '2027-01-01' };
    expect(appliedSocialUpdate([social, undone], '2027-01-05')).toBeNull();
  });
});
