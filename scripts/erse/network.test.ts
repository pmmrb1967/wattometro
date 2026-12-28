// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchErse } from './fetch';
import {
  findWorkbooks,
  mergeTables,
  networkFileSchema,
  readWorkbook,
  type NetworkTable,
} from './network';

const KVA = [1.15, 2.3, 3.45, 4.6, 5.75, 6.9, 10.35, 13.8, 17.25, 20.7, 27.6, 34.5, 41.4];
type Row = (string | number)[];

/** A workbook with ERSE's sheets and titles, and invented prices (0,05 €/kVA; social 0,03). */
function workbook(
  change: { access?: (rows: Row[]) => Row[]; social?: (rows: Row[]) => Row[] } = {},
) {
  const row = (kva: number, perKva: number): Row => [kva, Number((kva * perKva).toFixed(4))];
  const access: Row[] = [
    ['TARIFA DE ACESSO ÀS REDES EM BTN (>20,7 kVA)', 'PREÇOS'],
    ['Potência contratada', 'EUR/dia'],
    ...KVA.slice(10).map((kva) => row(kva, 0.05)),
    ['Energia ativa', 'EUR/kWh'],
    ['Horas de ponta', 0.2],
    ['TARIFA DE ACESSO ÀS REDES EM BTN (≤20,7 kVA)', 'PREÇOS'],
    ['Potência contratada', 'EUR/dia'],
    ...KVA.slice(0, 10).map((kva) => row(kva, 0.05)),
    ['Energia ativa', 'EUR/kWh'],
    ['Tarifa simples', 0.06],
    ['TARIFA DE ACESSO ÀS REDES EM BTN (IP ≤ 20,7 kVA)', 'PREÇOS'],
    ['Contratada', 0.05],
  ];
  const social: Row[] = [
    ['TARIFA SOCIAL DE ACESSO ÀS REDES EM BTN\n(≤ 6,9 kVA)', 'PREÇOS'],
    ['Potência contratada', '(kVA)', 'EUR/dia'],
    [1.15, 0.9],
    ['DESCONTO TARIFA SOCIAL EM BTN\n(≤ 6,9 kVA)', 'PREÇOS'],
    ['Potência contratada', '(kVA)', 'EUR/dia'],
    // ERSE prints 5,75 as 5,7 here.
    ...KVA.slice(0, 6).map((kva): Row => [
      kva === 5.75 ? 5.7 : kva,
      Number((kva * 0.03).toFixed(4)),
    ]),
    ['Energia ativa', 'EUR/kWh'],
    ['Tarifa simples', 4.7e-2],
    ['Horas de vazio', 4.7e-2],
  ];
  const strings: string[] = [];
  const escape = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const sheet = (rows: Row[]) =>
    `<worksheet><sheetData>${rows
      .map(
        (cells, r) =>
          `<row r="${r + 1}">${cells
            .map((cell, c) => {
              const ref = `${String.fromCharCode(66 + c)}${r + 1}`;
              return typeof cell === 'number'
                ? `<c r="${ref}" s="3"><v>${cell}</v></c>`
                : `<c r="${ref}" t="s"><v>${strings.push(cell) - 1}</v></c><c r="Z1" s="1"/>`;
            })
            .join('')}</row>`,
      )
      .join('')}</sheetData></worksheet>`;
  const one = sheet(change.access?.(access) ?? access);
  const two = sheet(change.social?.(social) ?? social);
  return zipSync({
    'xl/workbook.xml': strToU8(
      '<workbook><sheets><sheet name="Tarifa Social Acesso" sheetId="1" r:id="rId1"/><sheet name="Tarifas Acesso" sheetId="2" r:id="rId2"/></sheets></workbook>',
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    ),
    'xl/worksheets/sheet1.xml': strToU8(two),
    'xl/worksheets/sheet2.xml': strToU8(one),
    'xl/sharedStrings.xml': strToU8(
      `<sst>${strings.map((text) => `<si><t xml:space="preserve">${escape(text)}</t></si>`).join('')}</sst>`,
    ),
  });
}

const URL_1 = 'https://example.com/a.xlsx';
const read = (xlsx = workbook(), date = '2030-01-01') => readWorkbook(xlsx, date, URL_1);

describe("ERSE's tariff workbooks", () => {
  it('are found on the page with the day they apply from', () => {
    const html = `<ul>
      <li><a rel="noopener" href="/media/b/s_tarifas_net.xlsx" title="x">Quadros de Tarifas Energia El&#xE9;trica</a>&nbsp;vigentes a partir de 1 de janeiro de 2027 (ficheiro excel)</li>
      <li><a href="/media/b/s_preços_net.xlsx">Quadros de preços regulados vigentes a partir de 01 de janeiro 2027</a></li>
      <li><a href="/media/a/s_tarifas_net_outubro-2026.xlsx">Quadros de Tarifas e Preços de Energia Elétrica vigentes a partir de 1 de outubro de 2026</a></li>
    </ul>`;
    expect(findWorkbooks(html, 'https://www.erse.pt/x/')).toEqual([
      {
        validFrom: '2026-10-01',
        url: 'https://www.erse.pt/media/a/s_tarifas_net_outubro-2026.xlsx',
      },
      { validFrom: '2027-01-01', url: 'https://www.erse.pt/media/b/s_tarifas_net.xlsx' },
    ]);
  });

  it('give every tier in micro-euros', () => {
    const table = read();
    expect(table.accessPerDay).toMatchObject({ 1150: 57_500, 6900: 345_000, 41400: 2_070_000 });
    expect(Object.keys(table.accessPerDay)).toHaveLength(13);
    expect(table.socialDiscountPerDay).toMatchObject({ 5750: 172_500, 6900: 207_000 });
    expect(table.socialDiscountPerKwh).toBe(47_000);
  });

  it('are refused when anything is not as expected', () => {
    const without = (kva: number) => (rows: Row[]) => rows.filter((row) => row[0] !== kva);
    expect(() => read(workbook({ access: without(4.6) }))).toThrow(/tiers/);
    expect(() => read(workbook({ social: without(6.9) }))).toThrow(/tiers/);
    expect(() =>
      read(workbook({ access: (rows) => rows.map((row) => (row[0] === 6.9 ? [6.9, 0.01] : row)) })),
    ).toThrow(/not dearer/);
    expect(() =>
      read(
        workbook({
          social: (rows) => rows.map((row) => (row[0] === 'Horas de vazio' ? [row[0], 0.05] : row)),
        }),
      ),
    ).toThrow(/per kWh/);
    expect(() => read(workbook({ access: () => [['Outra coisa', 'PREÇOS']] }))).toThrow(/0 tables/);
  });
});

describe('mergeTables', () => {
  const base = read();
  const at = (validFrom: string, factor = 1): NetworkTable => ({
    ...base,
    validFrom,
    accessPerDay: Object.fromEntries(
      Object.entries(base.accessPerDay).map(([va, price]) => [va, Math.round(price * factor)]),
    ),
  });

  it('adds a new year, and a mid-year table only when it changes something', () => {
    const merged = mergeTables(
      [at('2030-01-01')],
      [at('2029-01-01'), at('2030-10-01'), at('2031-01-01'), at('2031-07-01', 0.9)],
    );
    expect(merged.map((table) => table.validFrom)).toEqual([
      '2030-01-01',
      '2031-01-01',
      '2031-07-01',
    ]);
  });

  it('keeps a table whose file only moved, takes a correction, refuses an implausible one', () => {
    const kept = [at('2030-01-01')];
    expect(
      mergeTables(kept, [{ ...at('2030-01-01'), file: 'https://example.com/b.xlsx' }]),
    ).toEqual(kept);
    expect(mergeTables(kept, [at('2030-01-01', 0.95)])[0]?.accessPerDay['6900']).toBe(327_750);
    expect(() => mergeTables(kept, [at('2031-01-01', 0.4)])).toThrow(/Implausible/);
  });
});

it('the data in the app is valid and in order', () => {
  const file = networkFileSchema.parse(
    JSON.parse(readFileSync('src/data/network-power.json', 'utf8')),
  );
  expect(mergeTables(file.tables, [])).toEqual(file.tables);
});

describe('fetchErse', () => {
  afterEach(() => vi.restoreAllMocks());

  it('tries again when there is no answer, but not after a refusal', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response('ok'));
    expect(await (await fetchErse('https://example.com/', [0, 0])).text()).toBe('ok');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockReset().mockResolvedValue(new Response('', { status: 404 }));
    await expect(fetchErse('https://example.com/', [0, 0])).rejects.toThrow('HTTP 404');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockReset().mockRejectedValue(new TypeError('fetch failed'));
    await expect(fetchErse('https://example.com/', [0])).rejects.toThrow('fetch failed');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
