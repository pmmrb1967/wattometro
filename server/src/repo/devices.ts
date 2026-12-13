// SPDX-License-Identifier: AGPL-3.0-or-later
import type { DeviceRole } from '../../../src/domain/device-role';
import { NO_USE, type LeftOnState } from '../../../src/domain/plug-left-on';
import type { Sql, Statement } from '../db';

export interface Device {
  id: string;
  householdId: string;
  name: string;
  /** What it measures (src/domain/device-role.ts). */
  role: DeviceRole;
  model: string | null;
  firmware: string | null;
  scriptVersion: string | null;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  /** Switching it (migration 0036, docs/shelly.md "Ligar e desligar"). */
  switching: DeviceSwitching;
  /** What is plugged into it (migration 0037, plug-appliance.ts). */
  plugged: DevicePlugged;
}

export interface DevicePlugged {
  /** The names of the appliances on it; null for a plug used by several (never warned about). */
  applianceLabels: string[] | null;
  /** A use of another power the Cron found, until dismissed or the appliance is back. */
  other: { since: number; powerW: number } | null;
  /** The last time the user dismissed it. */
  otherDismissedAt: number | null;
  /** Tell when it has drawn power this long, min (migration 0039); null: never. */
  leftOnAfterMin: number | null;
  /** Its current use as the Cron follows it (src/domain/plug-left-on.ts). */
  leftOn: LeftOnState;
}

export const NOTHING_PLUGGED: DevicePlugged = {
  applianceLabels: null,
  other: null,
  otherDismissedAt: null,
  leftOnAfterMin: null,
  leftOn: NO_USE,
};

export interface DeviceSwitching {
  /** The app may switch it off near the meter's cut, and back on (only what it cut). */
  canShed: boolean;
  /** An appliance that must not be interrupted: never shed, and the app asks first. */
  keepOn: boolean;
  keepOnNote: string | null;
  /** Its relay as the script last said; null when the script does not say (no switch then). */
  relayOn: boolean | null;
  /** The power of the newest minute it sent, W. */
  lastPowerW: number | null;
  /** It has a token for the fast channel (migration 0041). */
  hasLink: boolean;
}

export const NO_SWITCHING: DeviceSwitching = {
  canShed: false,
  keepOn: false,
  keepOnNote: null,
  relayOn: null,
  lastPowerW: null,
  hasLink: false,
};

/** A device as ingest sees it: with its request counter for the current minute. */
export interface IngestDevice extends Device {
  /** Start of the minute rateCount refers to (epoch seconds), or null before the first request. */
  rateWindow: number | null;
  rateCount: number;
}

export interface NewDevice {
  householdId: string;
  name: string;
  role?: DeviceRole;
  model?: string;
  /** SHA-256 of the token (hex); see auth.ts. */
  tokenHash: string;
}

interface DeviceRow {
  id: string;
  household_id: string;
  name: string;
  role: DeviceRole;
  model: string | null;
  firmware: string | null;
  script_version: string | null;
  created_at: number;
  last_seen_at: number | null;
  revoked_at: number | null;
  can_shed: number;
  keep_on: number;
  keep_on_note: string | null;
  relay_on: number | null;
  last_power_w: number | null;
  appliance_labels: string | null;
  other_since: number | null;
  other_w: number | null;
  other_dismissed_at: number | null;
  left_on_after_min: number | null;
  on_since: number | null;
  on_last: number | null;
  left_on_told: number | null;
  has_link: number;
}

interface IngestDeviceRow extends DeviceRow {
  rate_window: number | null;
  rate_count: number;
}

/** Never selects token_hash: it is only compared inside SQL. */
const COLUMNS = `id, household_id, name, role, model, firmware, script_version, created_at,
  last_seen_at, revoked_at, can_shed, keep_on, keep_on_note, relay_on, last_power_w,
  appliance_labels, other_since, other_w, other_dismissed_at, left_on_after_min, on_since,
  on_last, left_on_told, link_token_hash IS NOT NULL AS has_link`;

/** The stored JSON array of names; anything else reads as none. */
function labelsOf(json: string | null): string[] | null {
  if (json === null) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')
      ? (parsed as string[])
      : null;
  } catch {
    return null;
  }
}

const fromRow = (row: DeviceRow): Device => ({
  id: row.id,
  householdId: row.household_id,
  name: row.name,
  role: row.role,
  model: row.model,
  firmware: row.firmware,
  scriptVersion: row.script_version,
  createdAt: row.created_at,
  lastSeenAt: row.last_seen_at,
  revokedAt: row.revoked_at,
  switching: {
    canShed: row.can_shed === 1,
    keepOn: row.keep_on === 1,
    keepOnNote: row.keep_on_note,
    relayOn: row.relay_on === null ? null : row.relay_on === 1,
    lastPowerW: row.last_power_w,
    hasLink: row.has_link === 1,
  },
  plugged: {
    applianceLabels: labelsOf(row.appliance_labels),
    other:
      row.other_since === null || row.other_w === null
        ? null
        : { since: row.other_since, powerW: row.other_w },
    otherDismissedAt: row.other_dismissed_at,
    leftOnAfterMin: row.left_on_after_min,
    leftOn: { since: row.on_since, last: row.on_last, told: row.left_on_told },
  },
});

export async function createDevice(sql: Sql, device: NewDevice, now: number): Promise<Device> {
  const id = crypto.randomUUID();
  await sql.run(
    'INSERT INTO devices (id, household_id, name, role, model, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id,
    device.householdId,
    device.name,
    device.role ?? 'house',
    device.model ?? null,
    device.tokenHash,
    now,
  );
  return {
    id,
    householdId: device.householdId,
    name: device.name,
    role: device.role ?? 'house',
    model: device.model ?? null,
    firmware: null,
    scriptVersion: null,
    createdAt: now,
    lastSeenAt: null,
    revokedAt: null,
    switching: NO_SWITCHING,
    plugged: NOTHING_PLUGGED,
  };
}

export async function listDevices(sql: Sql, householdId: string): Promise<Device[]> {
  const rows = await sql.all<DeviceRow>(
    `SELECT ${COLUMNS} FROM devices WHERE household_id = ? ORDER BY created_at, id`,
    householdId,
  );
  return rows.map(fromRow);
}

/** The device a token belongs to, unless it was revoked. */
export async function findActiveDeviceByTokenHash(
  sql: Sql,
  tokenHash: string,
): Promise<IngestDevice | null> {
  const row = await sql.first<IngestDeviceRow>(
    `SELECT ${COLUMNS}, rate_window, rate_count FROM devices WHERE token_hash = ? AND revoked_at IS NULL`,
    tokenHash,
  );
  return row ? { ...fromRow(row), rateWindow: row.rate_window, rateCount: row.rate_count } : null;
}

export interface DeviceReport {
  now: number;
  model: string | null;
  firmware: string | null;
  scriptVersion: string;
  rateWindow: number;
  rateCount: number;
  /** The relay, when the script says (plug script 0.2.0+). */
  relayOn?: boolean;
  /** The power of the newest minute sent, W. */
  lastPowerW?: number;
}

/** Records an ingest request; runs in the same batch as the readings it brought. */
export function deviceSeenStatement(deviceId: string, report: DeviceReport): Statement {
  return {
    query: `UPDATE devices SET last_seen_at = ?, model = COALESCE(?, model), firmware = COALESCE(?, firmware),
      script_version = ?, rate_window = ?, rate_count = ?, relay_on = COALESCE(?, relay_on),
      last_power_w = COALESCE(?, last_power_w) WHERE id = ?`,
    params: [
      report.now,
      report.model,
      report.firmware,
      report.scriptVersion,
      report.rateWindow,
      report.rateCount,
      report.relayOn === undefined ? null : Number(report.relayOn),
      report.lastPowerW ?? null,
      deviceId,
    ],
  };
}

export interface DeviceChange {
  name: string;
  role?: DeviceRole;
  canShed?: boolean;
  keepOn?: boolean;
  keepOnNote?: string | null;
  /** What is plugged into it (null: several); changing it forgets the warning. */
  applianceLabels?: string[] | null;
  /** Tell when it has drawn power this long, min; null: never. */
  leftOnAfterMin?: number | null;
}

/**
 * Renames a device and, when given, changes what it measures and how the app
 * may switch it. Scoped by household, so one household can never change
 * another's device. An appliance not to interrupt is never shed.
 */
export async function updateDevice(
  sql: Sql,
  householdId: string,
  deviceId: string,
  change: DeviceChange,
): Promise<void> {
  const flag = (value: boolean | undefined) => (value === undefined ? null : Number(value));
  await sql.run(
    `UPDATE devices SET name = ?, role = COALESCE(?, role), keep_on = COALESCE(?, keep_on),
       keep_on_note = CASE WHEN ? THEN ? ELSE keep_on_note END,
       can_shed = CASE WHEN COALESCE(?, keep_on) = 1 THEN 0 ELSE COALESCE(?, can_shed) END
     WHERE id = ? AND household_id = ? AND revoked_at IS NULL`,
    change.name,
    change.role ?? null,
    flag(change.keepOn),
    Number(change.keepOnNote !== undefined),
    change.keepOnNote ?? null,
    flag(change.keepOn),
    flag(change.canShed),
    deviceId,
    householdId,
  );
  if (change.leftOnAfterMin !== undefined) {
    await sql.run(
      `UPDATE devices SET left_on_after_min = ?
       WHERE id = ? AND household_id = ? AND revoked_at IS NULL`,
      change.leftOnAfterMin,
      deviceId,
      householdId,
    );
  }
  if (change.applianceLabels !== undefined) {
    await sql.run(
      `UPDATE devices SET appliance_labels = ?, other_since = NULL, other_w = NULL
       WHERE id = ? AND household_id = ? AND revoked_at IS NULL`,
      change.applianceLabels === null ? null : JSON.stringify(change.applianceLabels),
      deviceId,
      householdId,
    );
  }
}

/**
 * A new token for the plug's fast channel (migration 0041), replacing the
 * old one; false when the device is not a plug or circuit of the household.
 */
export async function setLinkToken(
  sql: Sql,
  householdId: string,
  deviceId: string,
  tokenHash: string,
): Promise<boolean> {
  const [changed] = await sql.batch([
    {
      query: `UPDATE devices SET link_token_hash = ?
       WHERE id = ? AND household_id = ? AND revoked_at IS NULL AND role != 'house'`,
      params: [tokenHash, deviceId, householdId],
    },
  ]);
  return (changed ?? 0) > 0;
}

/** The plug a fast-channel token belongs to (active, not the house's), or null. */
export async function findLinkDevice(
  sql: Sql,
  tokenHash: string,
): Promise<{ id: string; householdId: string } | null> {
  return sql.first<{ id: string; householdId: string }>(
    `SELECT id, household_id AS householdId FROM devices
     WHERE link_token_hash = ? AND revoked_at IS NULL AND role != 'house'`,
    tokenHash,
  );
}

/** The relay as the plug just said over its fast channel (a button, or an order applied). */
export async function setRelayOn(sql: Sql, deviceId: string, on: boolean): Promise<void> {
  await sql.run('UPDATE devices SET relay_on = ? WHERE id = ?', Number(on), deviceId);
}

/** The plug's current use, as the Cron follows it (server/src/plug-left-on.ts). */
export async function setPlugLeftOn(sql: Sql, deviceId: string, state: LeftOnState): Promise<void> {
  await sql.run(
    'UPDATE devices SET on_since = ?, on_last = ?, left_on_told = ? WHERE id = ?',
    state.since,
    state.last,
    state.told,
    deviceId,
  );
}

/** The Cron's verdict on a plug (server/src/plug-appliance.ts): another appliance, or none. */
export async function setPlugOther(
  sql: Sql,
  deviceId: string,
  other: { since: number; powerW: number } | null,
): Promise<void> {
  await sql.run(
    'UPDATE devices SET other_since = ?, other_w = ? WHERE id = ?',
    other?.since ?? null,
    other?.powerW ?? null,
    deviceId,
  );
}

/** The user saw the warning: forgotten until another use. False for another household's device. */
export async function dismissPlugOther(
  sql: Sql,
  householdId: string,
  deviceId: string,
  now: number,
): Promise<boolean> {
  const [changed] = await sql.batch([
    {
      query: `UPDATE devices SET other_since = NULL, other_w = NULL, other_dismissed_at = ?
       WHERE id = ? AND household_id = ? AND revoked_at IS NULL`,
      params: [now, deviceId, householdId],
    },
  ]);
  return (changed ?? 0) > 0;
}

/** Scoped by household, so one household can never revoke another's device. */
export async function revokeDevice(
  sql: Sql,
  householdId: string,
  deviceId: string,
  now: number,
): Promise<void> {
  await sql.run(
    'UPDATE devices SET revoked_at = ? WHERE id = ? AND household_id = ? AND revoked_at IS NULL',
    now,
    deviceId,
    householdId,
  );
}
