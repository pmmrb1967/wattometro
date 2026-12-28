// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * ERSE's tariff workbook ("Quadros de Tarifas Energia Elétrica", .xlsx) → the
 * power prices and tarifa social discounts of src/data/network-power.json.
 * Everything is checked: a workbook that is not exactly as expected gives an
 * error, never a guess (docs/network-power.md).
 */
import { strFromU8, unzipSync } from 'fflate';
import { z } from 'zod';
import powerTiers from '../../src/data/power-tiers.json';

const TIERS_VA: readonly number[] = powerTiers.tiersVa;
const SOCIAL_TIERS_VA = TIERS_VA.filter((va) => va <= 6900);

const prices = z.record(z.string(), z.number().int().positive());
export const tableSchema = z.object({
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  file: z.string().url(),
  accessPerDay: prices,
  socialDiscountPerDay: prices,
  socialDiscountPerKwh: z.number().int().positive(),
});
export type NetworkTable = z.infer<typeof tableSchema>;
export const networkFileSchema = z.object({
  source: z.string(),
  consulted: z.string(),
  region: z.string(),
  tables: z.array(tableSchema).min(1),
});

type Cell = string | number;
type Row = Cell[];

const MONTHS =
  'janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro'.split(
    ' ',
  );

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
const decodeEntities = (text: string) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&(\w+);/g, (all, name: string) => ENTITIES[name] ?? all);
const plain = (html: string) =>
  decodeEntities(html.replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();

/** The workbooks linked from ERSE's page, with the day each applies from; oldest first. */
export function findWorkbooks(html: string, base: string): { validFrom: string; url: string }[] {
  const found = new Map<string, string>();
  for (const [, item = ''] of html.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
    const date =
      /Quadros de Tarifas .*vigentes a partir de (\d{1,2}) de (\p{L}+)(?: de)? (\d{4})/u.exec(
        plain(item),
      );
    const href = /href="([^"]*tarifas[^"]*\.xlsx)"/i.exec(item)?.[1];
    const month = date ? MONTHS.indexOf(date[2]!.toLowerCase()) + 1 : 0;
    if (!date || !href || month === 0) continue;
    const validFrom = `${date[3]}-${String(month).padStart(2, '0')}-${date[1]!.padStart(2, '0')}`;
    if (!found.has(validFrom)) found.set(validFrom, new URL(decodeEntities(href), base).href);
  }
  return [...found]
    .map(([validFrom, url]) => ({ validFrom, url }))
    .sort((a, b) => a.validFrom.localeCompare(b.validFrom));
}

const attribute = (tag: string, name: string) =>
  new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

/** A sheet's rows, each with its non-empty cells from left to right. */
export function readSheet(xlsx: Uint8Array, name: string): Row[] {
  const files = unzipSync(xlsx);
  const text = (path: string) => {
    const file = files[path];
    if (!file) throw new Error(`Workbook without ${path}`);
    return strFromU8(file);
  };
  const shared = [...text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(
    ([, item = '']) =>
      decodeEntities(
        [...item.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((part) => part[1]).join(''),
      ),
  );
  const sheet = [...text('xl/workbook.xml').matchAll(/<sheet\s[^>]*>/g)].find(
    ([tag]) => decodeEntities(attribute(tag, 'name')) === name,
  );
  if (!sheet) throw new Error(`Workbook without the sheet "${name}"`);
  const id = attribute(sheet[0], 'r:id');
  const target = [...text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*>/g)].find(
    ([tag]) => attribute(tag, 'Id') === id,
  );
  if (!target) throw new Error(`Workbook without the file of "${name}"`);
  const path = attribute(target[0], 'Target');
  const xml = text(path.startsWith('/') ? path.slice(1) : `xl/${path}`);
  const rows: Row[] = [];
  for (const [, row = ''] of xml.matchAll(/<row(?:\s[^>]*[^/])?>([\s\S]*?)<\/row>/g)) {
    const cells: Row = [];
    for (const [, tag = '', body = ''] of row.matchAll(/<c(\s[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const value = /<v>([^<]*)<\/v>/.exec(body)?.[1];
      if (value === undefined) continue;
      const cell =
        attribute(tag, 't') === 's'
          ? (shared[Number(value)] ?? '').replace(/\s+/g, ' ').trim()
          : Number(value);
      if (cell !== '' && (typeof cell === 'string' || Number.isFinite(cell))) cells.push(cell);
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

/** €/day or €/kWh, published with 4 decimals → µ€. */
const micro = (euros: number) => Math.round(euros * 10_000) * 100;

/** ERSE's kVA as a tier (the social table prints 5,75 as 5,7). */
function tierOf(kva: number): string {
  const tier = TIERS_VA.find((va) => Math.abs(va - kva * 1000) <= 60);
  if (tier === undefined) throw new Error(`Unknown tier: ${kva} kVA`);
  return String(tier);
}

/** The table under a title: its power prices by tier, then its energy prices. */
function section(rows: readonly Row[], title: RegExp) {
  const starts = rows.flatMap((row, index) =>
    row.some((cell) => typeof cell === 'string' && title.test(cell)) && row.includes('PREÇOS')
      ? [index]
      : [],
  );
  if (starts.length !== 1) throw new Error(`${starts.length} tables for ${title}`);
  const power: Record<string, number> = {};
  const energy: number[] = [];
  let part: 'power' | 'energy' | null = null;
  for (const row of rows.slice(starts[0]! + 1)) {
    if (row.includes('PREÇOS')) break;
    if (row.includes('Potência contratada')) part = 'power';
    else if (row.includes('Energia ativa')) part = 'energy';
    const numbers = row.filter((cell) => typeof cell === 'number');
    if (numbers.length === 0) continue;
    if (part === 'power' && numbers.length === 2) {
      power[tierOf(numbers[0]!)] = micro(numbers[1]!);
    } else if (part === 'energy' && numbers.length === 1) energy.push(micro(numbers[0]!));
    else throw new Error(`Unexpected row under ${title}: ${row.join(' | ')}`);
  }
  return { power, energy };
}

function checkTiers(name: string, found: Record<string, number>, tiers: readonly number[]) {
  const keys = Object.keys(found).map(Number);
  if (keys.length !== tiers.length || !tiers.every((va) => found[va] !== undefined)) {
    throw new Error(`${name}: tiers ${keys.join(' ')}`);
  }
  tiers.forEach((va, index) => {
    const below = tiers[index - 1];
    if (below !== undefined && found[va]! <= found[below]!) {
      throw new Error(`${name}: ${va} VA is not dearer than ${below} VA`);
    }
  });
}

export function readWorkbook(xlsx: Uint8Array, validFrom: string, file: string): NetworkTable {
  const access = readSheet(xlsx, 'Tarifas Acesso');
  const upTo = section(access, /^TARIFA DE ACESSO ÀS REDES EM BTN \(≤ ?20,7 kVA\)$/);
  const above = section(access, /^TARIFA DE ACESSO ÀS REDES EM BTN \(> ?20,7 kVA\)$/);
  const social = section(
    readSheet(xlsx, 'Tarifa Social Acesso'),
    /^DESCONTO TARIFA SOCIAL EM BTN \(≤ ?6,9 kVA\)$/,
  );
  const accessPerDay = { ...upTo.power, ...above.power };
  checkTiers('Networks', accessPerDay, TIERS_VA);
  checkTiers('Tarifa social', social.power, SOCIAL_TIERS_VA);
  for (const va of SOCIAL_TIERS_VA) {
    if (social.power[va]! > accessPerDay[va]!) throw new Error(`Social discount over ${va} VA`);
  }
  // One discount for every option and period: the contract keeps a single one.
  const perKwh = [...new Set(social.energy)];
  if (perKwh.length !== 1) throw new Error(`Social discounts per kWh: ${perKwh.join(' ')}`);
  return tableSchema.parse({
    validFrom,
    file,
    accessPerDay,
    socialDiscountPerDay: social.power,
    socialDiscountPerKwh: perKwh[0],
  });
}

const values = (table: NetworkTable) =>
  JSON.stringify([
    ...TIERS_VA.map((va) => table.accessPerDay[va]),
    ...SOCIAL_TIERS_VA.map((va) => table.socialDiscountPerDay[va]),
    table.socialDiscountPerKwh,
  ]);

/** No price halves or doubles from one table to the next: that is a reading error. */
function checkChange(before: NetworkTable, after: NetworkTable) {
  const pairs: [number, number][] = [
    ...TIERS_VA.map((va): [number, number] => [before.accessPerDay[va]!, after.accessPerDay[va]!]),
    ...SOCIAL_TIERS_VA.map((va): [number, number] => [
      before.socialDiscountPerDay[va]!,
      after.socialDiscountPerDay[va]!,
    ]),
    [before.socialDiscountPerKwh, after.socialDiscountPerKwh],
  ];
  if (pairs.some(([a, b]) => b * 2 < a || b > a * 2)) {
    throw new Error(`Implausible change from ${before.validFrom} to ${after.validFrom}`);
  }
}

/** Joins the tables read to the ones kept; a mid-year table that changes nothing here is left out. */
export function mergeTables(
  kept: readonly NetworkTable[],
  read: readonly NetworkTable[],
): NetworkTable[] {
  const first = kept[0]?.validFrom ?? '';
  const byDate = new Map(kept.map((table) => [table.validFrom, table]));
  for (const table of read) {
    if (table.validFrom < first) continue;
    const same = byDate.get(table.validFrom);
    // The same prices in a file moved elsewhere: nothing to change.
    if (!same || values(same) !== values(table)) byDate.set(table.validFrom, table);
  }
  const sorted = [...byDate.values()].sort((a, b) => a.validFrom.localeCompare(b.validFrom));
  const result: NetworkTable[] = [];
  for (const table of sorted) {
    const before = result.at(-1);
    if (before) {
      checkChange(before, table);
      // A year's first table stays even unchanged: it says the year was read.
      if (!table.validFrom.endsWith('-01-01') && values(before) === values(table)) continue;
    }
    result.push(table);
  }
  return result;
}
