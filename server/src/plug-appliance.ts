// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Another appliance on a plug (src/domain/plug-appliance.ts, docs/shelly.md
 * "Aparelho da tomada"), checked by the Cron every 5 minutes for every
 * household, with or without push subscriptions: "Agora" shows what it found
 * (GET /v1/devices → other). Only the plugs the user said what is plugged
 * into; each reads its last WINDOW_S of minutes (20 rows).
 *
 * A use of another power is kept on the device (other_since, other_w) and
 * told once (the returned messages, sent by alerts.ts as "plugAppliance");
 * it is forgotten when the appliance is back, when the user dismisses it
 * (not told again for a use that began before), or changes the association.
 */
import { t } from '../../src/i18n/pt-PT';
import { appliancePowers, judgePlug } from '../../src/domain/plug-appliance';
import { isHouseMeter } from '../../src/domain/device-role';
import { formatLisbonTime } from '../../src/lib/time';
import { formatPower } from '../../src/lib/units';
import type { AlertMessage } from './alerts';
import type { Sql } from './db';
import { listAppliances } from './repo/appliances';
import { listDevices, setPlugOther } from './repo/devices';
import { plugMinutesSince } from './repo/readings';

/** Long enough for a use of 3 minutes with pauses, between two Cron runs. */
export const WINDOW_S = 20 * 60;

/** "o Aquecedor 1R ou o Aquecedor 2R" is long: the names as the user wrote them. */
const listOf = (labels: readonly string[]) =>
  labels.length <= 1 ? (labels[0] ?? '') : `${labels.slice(0, -1).join(', ')} ou ${labels.at(-1)}`;

/** The plugs' verdicts, saved; the messages to send for the uses of another power just found. */
export async function checkPlugAppliances(
  sql: Sql,
  householdId: string,
  now: number,
): Promise<AlertMessage[]> {
  const devices = await listDevices(sql, householdId);
  const watched = devices.filter(
    (device) =>
      device.revokedAt === null &&
      device.plugged.applianceLabels !== null &&
      device.plugged.applianceLabels.length > 0 &&
      !isHouseMeter(`${device.id}:0`, devices),
  );
  if (watched.length === 0) return [];
  const appliances = await listAppliances(sql, householdId);
  const messages: AlertMessage[] = [];
  for (const device of watched) {
    const labels = device.plugged.applianceLabels as string[];
    const minutes = await plugMinutesSince(sql, device.id, 0, now - WINDOW_S);
    const verdict = judgePlug(minutes, appliancePowers(labels, appliances));
    const known = device.plugged.other;
    if (verdict.kind === 'own' && known && verdict.at > known.since) {
      await setPlugOther(sql, device.id, null);
    }
    if (verdict.kind !== 'other') continue;
    // Dismissed while it ran: not told again.
    if (verdict.since <= (device.plugged.otherDismissedAt ?? 0)) continue;
    if (known?.since === verdict.since) continue;
    await setPlugOther(sql, device.id, { since: verdict.since, powerW: verdict.powerW });
    // A new use of another power while one is still shown: kept, not told twice.
    if (known) continue;
    messages.push({
      title: t.alerts.plugOtherTitle(device.name),
      body: t.alerts.plugOtherBody(
        formatLisbonTime(verdict.since),
        formatPower(verdict.powerW),
        listOf(labels),
      ),
      tag: `plug-other-${device.id}`,
      url: '/',
    });
  }
  return messages;
}
