// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * An order stored in device_commands (repo/switches.ts), sent at once over the
 * plug's fast channel when it has one. Done there, it is marked done, as the
 * script's acknowledgement would, so the next minute's answer does not bring
 * it back (and undo a button pressed meanwhile); otherwise it waits for the
 * plug's next minute, as before.
 */
import type { Sql } from '../db';
import { setRelayOn } from '../repo/devices';
import { ackStatement } from '../repo/switches';
import type { PlugLink } from './link';

export async function switchNow(
  sql: Sql,
  link: PlugLink | undefined,
  householdId: string,
  deviceId: string,
  order: { id: number; turnOn: boolean },
  now: number,
): Promise<boolean> {
  if (!link) return false;
  const result = await link.switch(householdId, deviceId, order.turnOn);
  if (result !== 'done') return false;
  // Only this order: a newer one stays pending.
  await sql.batch([ackStatement(deviceId, order.id, now)]);
  await setRelayOn(sql, deviceId, order.turnOn);
  return true;
}
