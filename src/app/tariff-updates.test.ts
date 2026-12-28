// SPDX-License-Identifier: AGPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tariff, TariffInput } from '../domain/tariff';
import { undoSocialUpdate, withSocialUpdates } from './tariff-updates';

const saveTariff = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({ saveTariff }));
vi.mock('../demo/mode', () => ({ isDemo: () => false }));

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

beforeEach(() => {
  saveTariff.mockReset();
  saveTariff.mockImplementation((input: TariffInput) =>
    Promise.resolve({ ok: true, tariff: { ...input, id: `new-${input.validFrom}` } }),
  );
});

describe('withSocialUpdates', () => {
  it('saves the new discounts once', async () => {
    const list = await withSocialUpdates([social], '2027-01-05');
    expect(list.map((tariff) => [tariff.validFrom, tariff.socialPowerPerDay])).toEqual([
      ['2026-03-10', 216_600],
      ['2027-01-01', 220_100],
    ]);
    expect(await withSocialUpdates(list, '2027-01-06')).toEqual(list);
    expect(saveTariff).toHaveBeenCalledTimes(1);
  });

  it('keeps the list when saving fails', async () => {
    saveTariff.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await withSocialUpdates([social], '2027-01-05')).toEqual([social]);
  });

  it('is not made again after undoing it', async () => {
    const [before, after] = (await withSocialUpdates([social], '2027-01-05')) as [Tariff, Tariff];
    const undone = await undoSocialUpdate([before, after], { before, after });
    expect(undone?.map((tariff) => [tariff.validFrom, tariff.socialPowerPerDay])).toEqual([
      ['2026-03-10', 216_600],
      ['2027-01-01', 216_600],
    ]);
    saveTariff.mockClear();
    expect(await withSocialUpdates(undone!, '2027-01-06')).toEqual(undone);
    expect(saveTariff).not.toHaveBeenCalled();
  });
});
