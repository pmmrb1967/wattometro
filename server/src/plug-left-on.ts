// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * An appliance left on (src/domain/plug-left-on.ts, docs/alerts.md), checked
 * by the Cron every 5 minutes, only when a device of the household wants the
 * alert: each plug with a time chosen reads its last WINDOW_S of minutes (20
 * rows) and keeps its current use on the device (on_since, on_last), written
 * only when it changes. Each use is told once.
 */
import { t } from '../../src/i18n/pt-PT';
import { isHouseMeter } from '../../src/domain/device-role';
import { followUse } from '../../src/domain/plug-left-on';
import { pluggedAt } from '../../src/domain/plug-labels';
import { formatDuration, formatLisbonTime } from '../../src/lib/time';
import { formatPower } from '../../src/lib/units';
import type { AlertMessage } from './alerts';
import type { Sql } from './db';
import { listDevices, setPlugLeftOn, type Device } from './repo/devices';
import { listPlugLabels } from './repo/plug-labels';
import { plugMinutesSince } from './repo/readings';

/** Two Cron runs and the plugs' idle minutes, sent in batches of 5. */
export const WINDOW_S = 20 * 60;

/** What the user said is on it now: the open "plugged" label, or its appliance; else the plug. */
async function whatIsOn(sql: Sql, device: Device, now: number): Promise<string | null> {
  // Only the labels open at this moment.
  const labels = await listPlugLabels(sql, device.householdId, now - 1, now + 1);
  const open = pluggedAt(labels, device.id, now);
  if (open) return open.label;
  const own = device.plugged.applianceLabels;
  return own && own.length === 1 ? (own[0] as string) : null;
}

export async function checkPlugsLeftOn(
  sql: Sql,
  householdId: string,
  now: number,
): Promise<AlertMessage[]> {
  const devices = await listDevices(sql, householdId);
  const watched = devices.filter(
    (device) =>
      device.revokedAt === null &&
      device.plugged.leftOnAfterMin !== null &&
      !isHouseMeter(`${device.id}:0`, devices),
  );
  const messages: AlertMessage[] = [];
  for (const device of watched) {
    const minutes = await plugMinutesSince(sql, device.id, 0, now - WINDOW_S);
    const before = device.plugged.leftOn;
    const { state, tell } = followUse(
      before,
      minutes,
      now,
      device.plugged.leftOnAfterMin as number,
    );
    if (state.since !== before.since || state.last !== before.last || state.told !== before.told) {
      await setPlugLeftOn(sql, device.id, state);
    }
    if (!tell) continue;
    const what = (await whatIsOn(sql, device, now)) ?? device.name;
    messages.push({
      title: t.alerts.plugLeftOnTitle(
        what,
        formatDuration(Math.floor((now - tell.since) / 60) * 60),
      ),
      body: t.alerts.plugLeftOnBody(
        formatLisbonTime(tell.since),
        formatPower(tell.powerW),
        device.name,
      ),
      tag: `plug-left-on-${device.id}`,
      url: '/',
    });
  }
  return messages;
}
