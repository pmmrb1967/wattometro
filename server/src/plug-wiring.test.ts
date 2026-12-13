// SPDX-License-Identifier: AGPL-3.0-or-later
/** The wiring up to each plug (migration 0040): the Cron's day, once it is over, and the route. */
import { beforeEach, describe, expect, it } from 'vitest';
import { memorySql } from '../test/sqlite';
import type { Sql } from './db';
import { createDevice } from './repo/devices';
import { createHousehold } from './repo/households';
import { listPlugWiring } from './repo/plug-wiring';
import { minuteStatements } from './repo/readings';
import { getState } from './repo/rollups';
import { LATE_SECONDS, runMaintenance, STATE } from './rollups';
import { measureWiring } from '../../src/domain/plug-wiring';

const at = (iso: string) => Date.parse(iso) / 1000;
/** A Lisbon winter day: midnight is 00:00 UTC. */
const DAY_START = at('2026-12-12T00:00:00Z');

let sql: Sql;
let householdId: string;
let house: string;
let plug: string;

beforeEach(async () => {
  sql = memorySql().sql;
  householdId = (await createHousehold(sql, 'Casa', 0)).id;
  const device = async (name: string, role: 'house' | 'appliance', token: string) =>
    (await createDevice(sql, { householdId, name, role, tokenHash: token.repeat(64) }, 0)).id;
  house = await device('Quadro', 'house', 'a');
  plug = await device('Quarto', 'appliance', 'b');
});

async function minute(
  deviceId: string,
  ts: number,
  voltageDv: number,
  watts: [number, number, number],
  channel = 0,
) {
  await sql.batch(
    minuteStatements(
      { id: deviceId, householdId },
      {
        ts,
        channel,
        samples: 60,
        energyWh: Math.round(watts[0] / 60),
        powerAvgW: watts[0],
        powerMinW: watts[1],
        powerMaxW: watts[2],
        voltageMinDv: voltageDv,
        voltageAvgDv: voltageDv,
        voltageMaxDv: voltageDv,
        pfAvgPct: 99,
        apparentMaxVa: null,
        seconds: null,
      },
    ),
  );
}

/** 12/12 as measured: the plug idle 2.2 V above the board, the heater 1.2 V below it. */
async function seedDay(houseChannel = 0) {
  for (let i = 0; i < 40; i++) {
    const ts = DAY_START + 3600 + i * 60;
    const on = i >= 30;
    // The grid moves both; the heater pulls the board down 1 V too.
    const grid = 2300 + (i % 3) - (on ? 10 : 0);
    await minute(house, ts, grid, [300, 250, 350], houseChannel);
    await minute(plug, ts, on ? grid - 12 : grid + 22, on ? [1409, 1400, 1420] : [0, 0, 0]);
  }
  // A minute it switched on mid-minute: not steady, left out.
  await minute(house, DAY_START + 7200, 2300, [300, 250, 350], houseChannel);
  await minute(plug, DAY_START + 7200, 2290, [700, 0, 1410]);
}

describe('plug wiring', () => {
  it('works out a day once it is over (and the late minutes in), once', async () => {
    await seedDay();
    const dayEnd = DAY_START + 86_400;
    await runMaintenance(sql, dayEnd + LATE_SECONDS - 60);
    expect(await listPlugWiring(sql, householdId, '2026-12-01')).toEqual([]);
    await runMaintenance(sql, dayEnd + LATE_SECONDS);
    const days = await listPlugWiring(sql, householdId, '2026-12-01');
    expect(days).toEqual([
      {
        deviceId: plug,
        day: '2026-12-12',
        idleMinutes: 30,
        idleDvSum: 22 * 30,
        onMinutes: 10,
        onDvSum: -12 * 10,
        // 1409 W at 227.8–228.0 V: 6.18 A.
        onMaSum: expect.any(Number) as number,
      },
    ]);
    expect(Math.round(days[0]!.onMaSum / 10)).toBe(6182);
    // (2.2 + 1.2) V / 6.18 A = 0.550 Ω.
    expect(measureWiring(days)?.resistanceMohm).toBe(550);
    expect(await getState(sql, STATE.wiredUntil(householdId))).toBe(dayEnd);
  });

  it('takes the house meter on whatever channel it measures', async () => {
    await seedDay(1);
    await runMaintenance(sql, DAY_START + 86_400 + LATE_SECONDS);
    expect(await listPlugWiring(sql, householdId, '2026-12-01')).toHaveLength(1);
  });
});
