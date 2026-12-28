// SPDX-License-Identifier: AGPL-3.0-or-later
/** Saves the tarifa social discounts ERSE changed (src/domain/network-power.ts). */
import { isDemo } from '../demo/mode';
import { socialUpdates } from '../domain/network-power';
import type { Tariff, TariffInput } from '../domain/tariff';
import { lisbonToday } from '../lib/time';
import { saveTariff } from './api';

const withTariff = (tariffs: readonly Tariff[], tariff: Tariff) =>
  [...tariffs.filter((item) => item.validFrom !== tariff.validFrom), tariff].sort((a, b) =>
    a.validFrom.localeCompare(b.validFrom),
  );

/**
 * The tariffs with this year's discounts, saved. Repeating it changes nothing;
 * when saving fails the list stays as it was, and the next visit tries again.
 */
export async function withSocialUpdates(
  tariffs: Tariff[],
  today = lisbonToday(),
): Promise<Tariff[]> {
  if (isDemo()) return tariffs;
  let list = tariffs;
  for (const update of socialUpdates(tariffs, today)) {
    const outcome = await saveTariff(update);
    if (!outcome.ok) break;
    list = withTariff(list, outcome.tariff);
  }
  return list;
}

/**
 * Undoes an update: the contract before it goes on from the same day. Kept as
 * a contract of its own, so that no device makes the update again.
 */
export async function undoSocialUpdate(
  tariffs: readonly Tariff[],
  { before, after }: { before: Tariff; after: Tariff },
): Promise<Tariff[] | null> {
  const old: TariffInput = { ...before, validFrom: after.validFrom };
  const outcome = await saveTariff(old);
  return outcome.ok ? withTariff(tariffs, outcome.tariff) : null;
}
