// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Cron jobs (server/wrangler.toml, every 5 minutes), always incremental:
 * - minutes → quarter hours → Lisbon days, and minutes → 10-minute voltage. Each run recomputes from a little
 *   before where the last one stopped (LATE_SECONDS), so minutes the Shelly
 *   sends late (its queue holds 4 h) still count. A first run, or one after a
 *   long stop, catches up at most MAX_SPAN_SECONDS at a time;
 * - once a day, deletes minutes and per-second values past their retention;
 * - once a Lisbon day is over (and LATE_SECONDS more), the wiring up to each
 *   plug that day (repo/plug-wiring.ts, src/domain/plug-wiring.ts);
 * - records the database size, so the app can warn before the 500 MB limit.
 */
import {
  HOUR,
  floorTo,
  lisbonDate,
  nextDate,
  QUARTER_HOUR,
  startOfLisbonDay,
} from '../../src/lib/time';
import type { Sql } from './db';
import { listHouseholdIds } from './repo/households';
import { purgeVisits } from './repo/admin';
import { listDevices } from './repo/devices';
import { houseChannel, rollUpPlugWiring } from './repo/plug-wiring';
import { purgeLoginFailures } from './repo/users';
import { LOCK_SECONDS } from './auth';
import { purgeRowsRead, utcDay } from './repo/usage';
import {
  firstMinute,
  getState,
  purgeReadings,
  rollUpDay,
  rollUpQuarterHours,
  rollUpVoltage10m,
  setState,
} from './repo/rollups';

export const LATE_SECONDS = 6 * HOUR;
export const MAX_SPAN_SECONDS = 7 * 24 * HOUR;
export const PURGE_EVERY_SECONDS = 24 * HOUR;
export const DEFAULT_RETENTION_1M_DAYS = 730;
export const DEFAULT_RETENTION_1S_DAYS = 90;
/**
 * The plugs' and circuits' (any device but the whole house's): their seconds
 * only confirm the appliances recognised lately, and their minutes are kept
 * longer as quarter hours and days, which stay. Shorter than the house's, so
 * each new plug adds little to D1 (docs/readings-1s.md).
 */
export const DEFAULT_PLUG_RETENTION_1M_DAYS = 365;
export const DEFAULT_PLUG_RETENTION_1S_DAYS = 30;
/** Days of visits kept for the administrator's panel (repo/admin.ts). */
export const VISITS_DAYS = 90;
const DAY = 24 * HOUR;
const TEN_MINUTES = 600;
const ceilTo = (ts: number, size: number) => floorTo(ts + size - 1, size);

export const STATE = {
  rolledUpUntil: (householdId: string) => `rollup_until:${householdId}`,
  /** The start of the first Lisbon day whose plug wiring is not worked out yet. */
  wiredUntil: (householdId: string) => `wiring_until:${householdId}`,
  purgedAt: 'purge_at',
  databaseBytes: 'db_size_bytes',
  /** When pnpm db:backup last made a copy (scripts/db-backup.ts writes it). */
  backupAt: 'backup_at',
} as const;

export interface MaintenanceConfig {
  retention1mDays?: number;
  retention1sDays?: number;
  plugRetention1mDays?: number;
  plugRetention1sDays?: number;
}

/** Rolls one household up as far as `now`, or MAX_SPAN_SECONDS further when catching up. */
async function rollUpHousehold(sql: Sql, householdId: string, now: number): Promise<void> {
  const until = await getState(sql, STATE.rolledUpUntil(householdId));
  const start = until === null ? await firstMinute(sql, householdId) : until - LATE_SECONDS;
  if (start === null) return;

  const from = floorTo(start, QUARTER_HOUR);
  // The quarter hour in progress is included, so today's figures stay fresh.
  const to = Math.min(floorTo(now, QUARTER_HOUR) + QUARTER_HOUR, from + MAX_SPAN_SECONDS);
  await rollUpQuarterHours(sql, householdId, from, to);
  // 10-minute intervals that touch [from, to): whole intervals, recomputed from all their minutes.
  await rollUpVoltage10m(sql, householdId, floorTo(from, TEN_MINUTES), ceilTo(to, TEN_MINUTES));
  for (let day = lisbonDate(from); startOfLisbonDay(day) < to; day = nextDate(day)) {
    await rollUpDay(
      sql,
      householdId,
      day,
      startOfLisbonDay(day),
      startOfLisbonDay(nextDate(day)),
      from,
      to,
    );
  }
  await setState(sql, STATE.rolledUpUntil(householdId), Math.min(to, now));
}

/** Days of wiring worked out on a household's first run (the plugs keep a year of minutes). */
export const WIRING_FIRST_DAYS = 37;

/**
 * The plugs' wiring of each Lisbon day over, once: a day is done when it ended
 * LATE_SECONDS ago (the plugs' late minutes in). Nothing is read on the other
 * runs of the day but the state.
 */
async function rollUpWiring(sql: Sql, householdId: string, now: number): Promise<void> {
  const until = await getState(sql, STATE.wiredUntil(householdId));
  let day = until === null ? lisbonDate(now - WIRING_FIRST_DAYS * DAY) : lisbonDate(until);
  const ready = (date: string) => startOfLisbonDay(nextDate(date)) + LATE_SECONDS <= now;
  if (!ready(day)) return;
  const devices = (await listDevices(sql, householdId)).filter((d) => d.revokedAt === null);
  const houses = devices.filter((device) => device.role === 'house');
  const plugs = devices.filter((device) => device.role !== 'house').map((device) => device.id);
  for (let count = 0; ready(day) && count < WIRING_FIRST_DAYS; count++) {
    const start = startOfLisbonDay(day);
    const end = startOfLisbonDay(nextDate(day));
    for (const house of plugs.length > 0 ? houses : []) {
      const channel = await houseChannel(sql, house.id, start, end);
      if (channel === null) continue;
      await rollUpPlugWiring(
        sql,
        householdId,
        { deviceId: house.id, channel },
        plugs,
        day,
        start,
        end,
      );
      break;
    }
    day = nextDate(day);
    await setState(sql, STATE.wiredUntil(householdId), startOfLisbonDay(day));
  }
}

export async function runMaintenance(
  sql: Sql,
  now: number,
  config: MaintenanceConfig = {},
): Promise<void> {
  const households = await listHouseholdIds(sql);
  for (const householdId of households) {
    await rollUpHousehold(sql, householdId, now);
    await rollUpWiring(sql, householdId, now);
  }

  const purgedAt = await getState(sql, STATE.purgedAt);
  if (purgedAt === null || now - purgedAt >= PURGE_EVERY_SECONDS) {
    const minutesBefore = now - (config.retention1mDays ?? DEFAULT_RETENTION_1M_DAYS) * DAY;
    const secondsBefore = now - (config.retention1sDays ?? DEFAULT_RETENTION_1S_DAYS) * DAY;
    const plugs = {
      minutesBefore: now - (config.plugRetention1mDays ?? DEFAULT_PLUG_RETENTION_1M_DAYS) * DAY,
      secondsBefore: now - (config.plugRetention1sDays ?? DEFAULT_PLUG_RETENTION_1S_DAYS) * DAY,
    };
    for (const householdId of households) {
      await purgeReadings(sql, householdId, minutesBefore, secondsBefore, plugs);
    }
    await purgeRowsRead(sql, utcDay(now - 7 * DAY));
    await purgeVisits(sql, lisbonDate(now - VISITS_DAYS * DAY));
    await setState(sql, STATE.purgedAt, now);
  }

  // Failed logins keep the caller's address (an HMAC) for 15 minutes at most.
  await purgeLoginFailures(sql, now, LOCK_SECONDS);

  const size = sql.sizeBytes ? await sql.sizeBytes() : null;
  if (size !== null) await setState(sql, STATE.databaseBytes, size);
}
