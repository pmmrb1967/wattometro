// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Updates src/data/network-power.json from ERSE's yearly tariff workbooks.
 *
 *   pnpm erse:network
 *
 * Source: the .xlsx files linked from ERSE's electricity tariffs page
 * (docs/network-power.md). Only public data: no user data involved.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lisbonToday } from '../src/lib/time';
import { fetchErse } from './erse/fetch';
import { findWorkbooks, mergeTables, networkFileSchema, readWorkbook } from './erse/network';

const PAGE = 'https://www.erse.pt/atividade/regulacao/tarifas-e-precos-eletricidade/';
const OUTPUT = resolve('src', 'data', 'network-power.json');

async function main(): Promise<void> {
  const workbooks = findWorkbooks(await (await fetchErse(PAGE)).text(), PAGE);
  if (workbooks.length === 0) throw new Error(`No tariff workbooks found in ${PAGE}`);
  const read = await Promise.all(
    workbooks.map(async ({ validFrom, url }) =>
      readWorkbook(new Uint8Array(await (await fetchErse(url)).arrayBuffer()), validFrom, url),
    ),
  );
  const file = networkFileSchema.parse(JSON.parse(readFileSync(OUTPUT, 'utf8')));
  const tables = mergeTables(file.tables, read);
  // Not a silent success when the page changed and this year's file was not recognised.
  const year = lisbonToday().slice(0, 4);
  const dates = read.map((table) => table.validFrom).join(', ');
  if (!tables.some((table) => table.validFrom.startsWith(year))) {
    throw new Error(`No table for ${year} (read: ${dates})`);
  }
  if (JSON.stringify(tables) === JSON.stringify(file.tables)) {
    console.log(`Already up to date (read: ${dates}).`);
    return;
  }
  writeFileSync(
    OUTPUT,
    `${JSON.stringify({ ...file, consulted: lisbonToday(), tables }, null, 2)}\n`,
  );
  console.log(`✔ ${tables.length} tables (read: ${dates}) → src/data/network-power.json`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
