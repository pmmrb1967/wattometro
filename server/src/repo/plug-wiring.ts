// SPDX-License-Identifier: AGPL-3.0-or-later
/** The wiring up to each plug, by day (migration 0040, src/domain/plug-wiring.ts). */
import { PLUG_ON_W } from '../../../src/nilm/plug-check';
import { STEADY_MIN_W, STEADY_SPREAD } from '../../../src/domain/plug-wiring';
import type { Sql } from '../db';

export interface PlugWiringDay {
  deviceId: string;
  day: string;
  idleMinutes: number;
  idleDvSum: number;
  onMinutes: number;
  onDvSum: number;
  onMaSum: number;
}

/**
 * One Lisbon day [start, end) of each plug against the house meter, minute by
 * minute (the same minute of both, by the primary key). Reads the plugs'
 * minutes of the day and, for each, the house's same minute.
 */
export async function rollUpPlugWiring(
  sql: Sql,
  householdId: string,
  house: { deviceId: string; channel: number },
  plugIds: readonly string[],
  day: string,
  start: number,
  end: number,
): Promise<void> {
  if (plugIds.length === 0) return;
  const idle = `p.power_max_w < ${PLUG_ON_W}`;
  const steady = `p.power_min_w >= ${STEADY_MIN_W}
    AND (p.power_max_w - p.power_min_w) * ${STEADY_SPREAD} <= p.power_max_w`;
  const drop = 'p.voltage_avg_dv - h.voltage_avg_dv';
  await sql.run(
    `INSERT INTO plug_wiring (household_id, device_id, day, idle_minutes, idle_dv_sum,
       on_minutes, on_dv_sum, on_ma_sum)
     SELECT p.household_id, p.device_id, ?,
       SUM(CASE WHEN ${idle} THEN 1 ELSE 0 END),
       SUM(CASE WHEN ${idle} THEN ${drop} ELSE 0 END),
       SUM(CASE WHEN ${steady} THEN 1 ELSE 0 END),
       SUM(CASE WHEN ${steady} THEN ${drop} ELSE 0 END),
       SUM(CASE WHEN ${steady} THEN p.power_avg_w * 10000 / p.voltage_avg_dv ELSE 0 END)
     FROM readings_1m p
     JOIN readings_1m h ON h.device_id = ? AND h.channel = ? AND h.ts = p.ts
     WHERE p.household_id = ? AND p.channel = 0 AND p.ts >= ? AND p.ts < ?
       AND p.device_id IN (${plugIds.map(() => '?').join(', ')})
       AND p.voltage_avg_dv > 0 AND h.voltage_avg_dv > 0
     GROUP BY p.device_id
     ON CONFLICT (device_id, day) DO UPDATE SET idle_minutes = excluded.idle_minutes,
       idle_dv_sum = excluded.idle_dv_sum, on_minutes = excluded.on_minutes,
       on_dv_sum = excluded.on_dv_sum, on_ma_sum = excluded.on_ma_sum`,
    day,
    house.deviceId,
    house.channel,
    householdId,
    start,
    end,
    ...plugIds,
  );
}

/** The channel the house device sent on in [start, end), or null when it sent nothing. */
export async function houseChannel(
  sql: Sql,
  deviceId: string,
  start: number,
  end: number,
): Promise<number | null> {
  for (let channel = 0; channel <= 3; channel++) {
    const row = await sql.first<{ ts: number }>(
      'SELECT ts FROM readings_1m WHERE device_id = ? AND channel = ? AND ts >= ? AND ts < ? LIMIT 1',
      deviceId,
      channel,
      start,
      end,
    );
    if (row) return channel;
  }
  return null;
}

/** The household's days from `fromDay` (Lisbon date), oldest first. */
export async function listPlugWiring(
  sql: Sql,
  householdId: string,
  fromDay: string,
): Promise<PlugWiringDay[]> {
  return sql.all<PlugWiringDay>(
    `SELECT device_id AS deviceId, day, idle_minutes AS idleMinutes, idle_dv_sum AS idleDvSum,
       on_minutes AS onMinutes, on_dv_sum AS onDvSum, on_ma_sum AS onMaSum
     FROM plug_wiring WHERE household_id = ? AND day >= ? ORDER BY day, device_id`,
    householdId,
    fromDay,
  );
}
