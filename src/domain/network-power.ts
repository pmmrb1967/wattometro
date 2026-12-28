// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * ERSE's regulated power prices and tarifa social discounts, by date
 * (src/data/network-power.json, docs/network-power.md), kept up to date by
 * `pnpm erse:network`. Also moves a contract's tarifa social discounts to the
 * new table, since ERSE sets them and every supplier applies them.
 */
import data from '../data/network-power.json';
import type { MicroEuros } from '../lib/money';
import type { LocalDate } from '../lib/time';
import { tariffOn, type Tariff, type TariffInput } from './tariff';

export interface NetworkPower {
  /** First day it applies to. */
  validFrom: LocalDate;
  /** Networks' part of the power term, µ€/day by tier in VA. */
  accessPerDay: Record<string, MicroEuros | undefined>;
  /** Tarifa social discounts: µ€/day by tier (up to 6,9 kVA) and µ€/kWh. */
  socialDiscountPerDay: Record<string, MicroEuros | undefined>;
  socialDiscountPerKwh: MicroEuros;
}

/** Oldest first. */
const TABLES: readonly NetworkPower[] = data.tables;

/** The latest table in force on a Lisbon day. */
export function networkPowerOn(
  date: LocalDate,
  tables: readonly NetworkPower[] = TABLES,
): NetworkPower | null {
  return tables.filter((table) => table.validFrom <= date).at(-1) ?? null;
}

/** ERSE sets new prices every 1 January: true when this year's are not in the app yet. */
export function networkPowerMissing(
  today: LocalDate,
  tables: readonly NetworkPower[] = TABLES,
): boolean {
  const table = networkPowerOn(today, tables);
  return table === null || table.validFrom.slice(0, 4) < today.slice(0, 4);
}

const hasDiscountsOf = (tariff: TariffInput, table: NetworkPower) =>
  tariff.socialPowerPerDay === table.socialDiscountPerDay[tariff.powerVa] &&
  tariff.socialEnergyPerKwh === table.socialDiscountPerKwh;

function withDiscountsOf<T extends TariffInput>(tariff: T, table: NetworkPower): T | null {
  const power = table.socialDiscountPerDay[tariff.powerVa];
  if (power === undefined) return null;
  return { ...tariff, socialPowerPerDay: power, socialEnergyPerKwh: table.socialDiscountPerKwh };
}

/**
 * The contracts to add so that the tarifa social follows ERSE's tables: a
 * contract in force when a table starts, with exactly the discounts of the one
 * before it, goes on from that day with the new ones. A contract that already
 * starts that day is the user's word (also after undoing) and is left alone.
 */
export function socialUpdates(
  tariffs: readonly Tariff[],
  today: LocalDate,
  tables: readonly NetworkPower[] = TABLES,
): TariffInput[] {
  const known: TariffInput[] = [...tariffs];
  const added: TariffInput[] = [];
  tables.forEach((table, index) => {
    const before = tables[index - 1];
    if (!before || table.validFrom > today) return;
    const tariff = tariffOn(known, table.validFrom);
    if (!tariff || tariff.validFrom === table.validFrom) return;
    if (!hasDiscountsOf(tariff, before) || hasDiscountsOf(tariff, table)) return;
    const moved = withDiscountsOf(tariff, table);
    if (!moved) return;
    const update = { ...moved, validFrom: table.validFrom };
    known.push(update);
    added.push(update);
  });
  return added;
}

/** The prices alone, to compare two contracts. */
const terms = (tariff: TariffInput) =>
  JSON.stringify([
    tariff.supplier,
    tariff.powerVa,
    tariff.option,
    tariff.cycle,
    tariff.periodsMap,
    tariff.fixedPerDay,
    tariff.energy,
    tariff.energyDiscountBp,
    tariff.socialFinancingPerKwh,
    tariff.iecPerKwh,
    tariff.cavPerMonth,
    tariff.dgegPerMonth,
    tariff.largeFamily,
  ]);

/** The latest such update already saved (on this device or another), with what it replaced. */
export function appliedSocialUpdate(
  tariffs: readonly Tariff[],
  today: LocalDate,
  tables: readonly NetworkPower[] = TABLES,
): { before: Tariff; after: Tariff } | null {
  const table = networkPowerOn(today, tables);
  const previous = table && tables[tables.indexOf(table) - 1];
  if (!table || !previous) return null;
  const after = tariffs.find((tariff) => tariff.validFrom === table.validFrom);
  const before = tariffOn(
    tariffs.filter((tariff) => tariff !== after),
    table.validFrom,
  );
  if (!after || !before || terms(before) !== terms(after)) return null;
  if (!hasDiscountsOf(before, previous) || !hasDiscountsOf(after, table)) return null;
  return hasDiscountsOf(after, previous) ? null : { before, after };
}
