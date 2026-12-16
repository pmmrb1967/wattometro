// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What was on each plug, and when (migration 0038, src/domain/plug-labels.ts).
 * Only plugs and circuits of the household, not revoked, can be labelled.
 */
import type { PlugLabel, PlugLabelKind, PlugSignature } from '../../../src/domain/plug-labels';
import type { Sql } from '../db';

interface LabelRow {
  id: string;
  device_id: string;
  kind: PlugLabelKind;
  start: number;
  end: number | null;
  label: string;
  power_w: number | null;
  peak_w: number | null;
  period_s: number | null;
}

const COLUMNS = 'id, device_id, kind, start, "end", label, power_w, peak_w, period_s';

const fromRow = (row: LabelRow): PlugLabel => ({
  id: row.id,
  deviceId: row.device_id,
  kind: row.kind,
  start: row.start,
  end: row.end,
  label: row.label,
  signature:
    row.power_w === null || row.peak_w === null
      ? null
      : { powerW: row.power_w, peakW: row.peak_w, periodS: row.period_s },
});

/** The labels that overlap [from, to), oldest first. */
export async function listPlugLabels(
  sql: Sql,
  householdId: string,
  from: number,
  to: number,
): Promise<PlugLabel[]> {
  const rows = await sql.all<LabelRow>(
    `SELECT ${COLUMNS} FROM plug_labels
     WHERE household_id = ? AND start < ? AND ("end" IS NULL OR "end" > ?)
     ORDER BY start, id`,
    householdId,
    to,
    from,
  );
  return rows.map(fromRow);
}

/** How many named uses the recognition looks at (plug-recognise.ts): the latest. */
const KNOWN_USES = 300;

/** The latest uses named with how they looked, newest first. */
export async function listKnownUses(sql: Sql, householdId: string): Promise<PlugLabel[]> {
  const rows = await sql.all<LabelRow>(
    `SELECT ${COLUMNS} FROM plug_labels
     WHERE household_id = ? AND kind = 'use' AND power_w IS NOT NULL
     ORDER BY start DESC LIMIT ?`,
    householdId,
    KNOWN_USES,
  );
  return rows.map(fromRow);
}

/** The household's plug or circuit, not revoked. */
async function isPlug(sql: Sql, householdId: string, deviceId: string): Promise<boolean> {
  const row = await sql.first<{ id: string }>(
    `SELECT id FROM devices
     WHERE id = ? AND household_id = ? AND revoked_at IS NULL AND role != 'house'`,
    deviceId,
    householdId,
  );
  return row !== null;
}

/**
 * What is plugged in from now on (null: nothing said, a plug for several):
 * what was plugged in before ends now. false: not this household's plug.
 */
export async function setPlugged(
  sql: Sql,
  householdId: string,
  deviceId: string,
  label: string | null,
  now: number,
): Promise<boolean> {
  if (!(await isPlug(sql, householdId, deviceId))) return false;
  await sql.batch([
    // Said and changed within the same second: the earlier one goes.
    {
      query: `DELETE FROM plug_labels WHERE household_id = ? AND device_id = ?
       AND kind = 'plugged' AND "end" IS NULL AND start >= ?`,
      params: [householdId, deviceId, now],
    },
    {
      query: `UPDATE plug_labels SET "end" = ? WHERE household_id = ? AND device_id = ?
       AND kind = 'plugged' AND "end" IS NULL`,
      params: [now, householdId, deviceId],
    },
    ...(label === null
      ? []
      : [
          {
            query: `INSERT INTO plug_labels (id, household_id, device_id, kind, start, "end", label, created_at)
             VALUES (?, ?, ?, 'plugged', ?, NULL, ?, ?)`,
            params: [crypto.randomUUID(), householdId, deviceId, now, label, now],
          },
        ]),
  ]);
  return true;
}

/**
 * Names one use of a plug, [start, end), replacing a name given to a use it
 * overlaps. null: not this household's plug.
 */
export async function nameUse(
  sql: Sql,
  householdId: string,
  deviceId: string,
  use: { start: number; end: number; label: string; signature?: PlugSignature | null },
  now: number,
): Promise<PlugLabel | null> {
  const signature = use.signature ?? null;
  if (!(await isPlug(sql, householdId, deviceId))) return null;
  const id = crypto.randomUUID();
  await sql.batch([
    {
      query: `DELETE FROM plug_labels WHERE household_id = ? AND device_id = ? AND kind = 'use'
       AND start < ? AND "end" > ?`,
      params: [householdId, deviceId, use.end, use.start],
    },
    {
      query: `INSERT INTO plug_labels
         (id, household_id, device_id, kind, start, "end", label, created_at, power_w, peak_w, period_s)
       VALUES (?, ?, ?, 'use', ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        id,
        householdId,
        deviceId,
        use.start,
        use.end,
        use.label,
        now,
        signature?.powerW ?? null,
        signature?.peakW ?? null,
        signature?.periodS ?? null,
      ],
    },
  ]);
  return {
    id,
    deviceId,
    kind: 'use',
    start: use.start,
    end: use.end,
    label: use.label,
    signature,
  };
}

/** false: no such label in the household. */
export async function deletePlugLabel(sql: Sql, householdId: string, id: string): Promise<boolean> {
  const [deleted] = await sql.batch([
    {
      query: 'DELETE FROM plug_labels WHERE id = ? AND household_id = ?',
      params: [id, householdId],
    },
  ]);
  return (deleted ?? 0) > 0;
}
