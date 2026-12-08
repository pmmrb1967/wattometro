// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Orders for the plugs' relays (migration 0036, docs/shelly.md "Ligar e
 * desligar"): one per device, the latest, sent back in the answer to its next
 * POST /v1/ingest until its script says it applied it.
 */
import type { Sql, Statement } from '../db';

export type SwitchSource = 'user' | 'auto';

export interface SwitchCommand {
  deviceId: string;
  /** Grows with each order: the script applies each id once. */
  id: number;
  turnOn: boolean;
  source: SwitchSource;
  createdAt: number;
  doneAt: number | null;
  /** An automatic cut: the house's peak that caused it, VA, and the plug's power then, W. */
  peakVa: number | null;
  shedW: number | null;
  notifiedAt: number | null;
}

interface CommandRow {
  device_id: string;
  id: number;
  turn_on: number;
  source: SwitchSource;
  created_at: number;
  done_at: number | null;
  peak_va: number | null;
  shed_w: number | null;
  notified_at: number | null;
}

const COLUMNS = 'device_id, id, turn_on, source, created_at, done_at, peak_va, shed_w, notified_at';

const fromRow = (row: CommandRow): SwitchCommand => ({
  deviceId: row.device_id,
  id: row.id,
  turnOn: row.turn_on === 1,
  source: row.source,
  createdAt: row.created_at,
  doneAt: row.done_at,
  peakVa: row.peak_va,
  shedW: row.shed_w,
  notifiedAt: row.notified_at,
});

export interface SwitchOrder {
  turnOn: boolean;
  source: SwitchSource;
  peakVa?: number;
  shedW?: number;
}

/**
 * Orders a device's relay, replacing any earlier order (sent or not). Only a
 * plug or a circuit of the household, not revoked; null otherwise.
 */
export async function orderSwitch(
  sql: Sql,
  householdId: string,
  deviceId: string,
  order: SwitchOrder,
  now: number,
): Promise<{ id: number } | null> {
  return sql.first<{ id: number }>(
    `INSERT INTO device_commands (device_id, household_id, id, turn_on, source, created_at, peak_va, shed_w)
     SELECT id, household_id, 1, ?, ?, ?, ?, ? FROM devices
     WHERE id = ? AND household_id = ? AND revoked_at IS NULL AND role != 'house'
     ON CONFLICT (device_id) DO UPDATE SET id = device_commands.id + 1,
       turn_on = excluded.turn_on, source = excluded.source, created_at = excluded.created_at,
       done_at = NULL, peak_va = excluded.peak_va, shed_w = excluded.shed_w, notified_at = NULL
     RETURNING id`,
    Number(order.turnOn),
    order.source,
    now,
    order.peakVa ?? null,
    order.shedW ?? null,
    deviceId,
    householdId,
  );
}

export async function listCommands(sql: Sql, householdId: string): Promise<SwitchCommand[]> {
  const rows = await sql.all<CommandRow>(
    `SELECT ${COLUMNS} FROM device_commands WHERE household_id = ?`,
    householdId,
  );
  return rows.map(fromRow);
}

/** The script applied order `id` (`k` in its payload); runs in the ingest's batch. */
export function ackStatement(deviceId: string, id: number, now: number): Statement {
  return {
    query:
      'UPDATE device_commands SET done_at = ? WHERE device_id = ? AND id = ? AND done_at IS NULL',
    params: [now, deviceId, id],
  };
}

/** The order the device has still to apply, if any. */
export async function pendingCommand(
  sql: Sql,
  deviceId: string,
): Promise<{ id: number; turnOn: boolean } | null> {
  const row = await sql.first<{ id: number; turn_on: number }>(
    'SELECT id, turn_on FROM device_commands WHERE device_id = ? AND done_at IS NULL',
    deviceId,
  );
  return row ? { id: row.id, turnOn: row.turn_on === 1 } : null;
}

/** A plug the app may shed (can_shed, not keep_on), with its latest order. */
export interface SheddablePlug {
  id: string;
  name: string;
  relayOn: boolean | null;
  powerW: number | null;
  command: SwitchCommand | null;
}

export async function sheddablePlugs(sql: Sql, householdId: string): Promise<SheddablePlug[]> {
  const rows = await sql.all<
    { d_id: string; name: string; relay_on: number | null; last_power_w: number | null } & {
      [K in keyof CommandRow]: CommandRow[K] | null;
    }
  >(
    `SELECT d.id AS d_id, d.name, d.relay_on, d.last_power_w, ${COLUMNS.split(', ')
      .map((column) => `c.${column}`)
      .join(', ')}
     FROM devices AS d LEFT JOIN device_commands AS c ON c.device_id = d.id
     WHERE d.household_id = ? AND d.can_shed = 1 AND d.keep_on = 0 AND d.revoked_at IS NULL
       AND d.role != 'house'`,
    householdId,
  );
  return rows.map((row) => ({
    id: row.d_id,
    name: row.name,
    relayOn: row.relay_on === null ? null : row.relay_on === 1,
    powerW: row.last_power_w,
    command: row.device_id === null ? null : fromRow(row as CommandRow),
  }));
}

/** Highest one-second peak of a meter since `from` (VA, W without one); null without minutes. */
export async function peakSince(
  sql: Sql,
  householdId: string,
  deviceId: string,
  channel: number,
  from: number,
): Promise<number | null> {
  const row = await sql.first<{ peak: number | null }>(
    `SELECT MAX(COALESCE(apparent_max_va, power_max_w)) AS peak FROM readings_1m
     WHERE household_id = ? AND device_id = ? AND channel = ? AND ts >= ?`,
    householdId,
    deviceId,
    channel,
    from,
  );
  return row?.peak ?? null;
}

/** Automatic orders since `from` nobody was told about yet (alerts.ts), with the device's name. */
export async function autoCommandsToTell(
  sql: Sql,
  householdId: string,
  from: number,
): Promise<(SwitchCommand & { name: string })[]> {
  const rows = await sql.all<CommandRow & { name: string }>(
    `SELECT ${COLUMNS.split(', ')
      .map((column) => `c.${column}`)
      .join(', ')}, d.name
     FROM device_commands AS c JOIN devices AS d ON d.id = c.device_id
     WHERE c.household_id = ? AND c.source = 'auto' AND c.notified_at IS NULL AND c.created_at >= ?`,
    householdId,
    from,
  );
  return rows.map((row) => ({ ...fromRow(row), name: row.name }));
}

export async function markNotified(
  sql: Sql,
  deviceId: string,
  id: number,
  now: number,
): Promise<void> {
  await sql.run(
    'UPDATE device_commands SET notified_at = ? WHERE device_id = ? AND id = ?',
    now,
    deviceId,
    id,
  );
}
