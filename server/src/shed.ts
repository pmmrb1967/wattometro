// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Automatic load shedding (docs/shelly.md, "Ligar e desligar"): when a minute
 * of the house's Shelly peaks above k × the contracted power (where the smart
 * meter starts counting towards a cut: src/data/power-trip.json), the plugs
 * marked as sheddable are ordered off, the largest first, until what is left
 * fits; the order reaches each plug in the answer to its next request, so
 * within about two minutes of the peak (the decision accepted on 2026-12-08:
 * enough for a moderate overload, not for a large one, which trips in about a
 * minute; a local cut by the panel's Shelly is for later).
 *
 * Back on: only what the app itself cut, at least MIN_OFF_SECONDS later, one
 * plug per minute, and only when the house's peak over the last
 * RECOVER_WINDOW_SECONDS plus that plug's power when cut stays under
 * RECOVER_SHARE of the limit. A plug the user switched (in the app) is not
 * the app's to switch back; one switched on at the plug itself is just on.
 *
 * Runs on each POST /v1/ingest of a house's Shelly: a few rows read a minute.
 */
import trip from '../../src/data/power-trip.json';
import { MIN_STEP_W } from '../../src/nilm/events';
import type { Sql } from './db';
import type { Device } from './repo/devices';
import { listTariffs } from './repo/tariffs';
import { lisbonDate } from '../../src/lib/time';
import { orderSwitch, peakSince, sheddablePlugs, type SheddablePlug } from './repo/switches';

/** k of the meter's curve (monophasic, the default: docs/contracted-power.md). */
export const SHED_FACTOR = trip.kSinglePhase;
export const MIN_OFF_SECONDS = 5 * 60;
export const RECOVER_WINDOW_SECONDS = 5 * 60;
export const RECOVER_SHARE = 0.9;
/** Only minutes this recent decide a cut: an old minute resent after a gap says nothing of now. */
export const RECENT_SECONDS = 3 * 60;

export interface ShedDecision {
  off: { id: string; powerW: number }[];
  /** At most one plug a minute. */
  on: string | null;
}

/** A plug's order is still on its way. */
const pending = (plug: SheddablePlug) => plug.command !== null && plug.command.doneAt === null;

/** What the app cut and may switch back on (its own order, applied, off). */
const cutByApp = (plug: SheddablePlug) =>
  plug.command !== null &&
  plug.command.source === 'auto' &&
  !plug.command.turnOn &&
  plug.command.doneAt !== null &&
  plug.relayOn !== true;

/**
 * `peakVa`: the newest minute's peak; `recentPeakVa`: the highest over the
 * last RECOVER_WINDOW_SECONDS (null when unknown: nothing goes back on).
 */
export function decideShed(
  peakVa: number,
  recentPeakVa: number | null,
  limitVa: number,
  plugs: readonly SheddablePlug[],
  now: number,
): ShedDecision {
  if (peakVa > limitVa) {
    const candidates = plugs
      .filter((plug) => plug.relayOn === true && !pending(plug))
      .filter((plug) => (plug.powerW ?? 0) >= MIN_STEP_W)
      .sort((a, b) => (b.powerW ?? 0) - (a.powerW ?? 0));
    const off: ShedDecision['off'] = [];
    let left = peakVa;
    for (const plug of candidates) {
      if (left <= limitVa) break;
      const powerW = plug.powerW ?? 0;
      off.push({ id: plug.id, powerW });
      left -= powerW;
    }
    return { off, on: null };
  }
  if (recentPeakVa === null) return { off: [], on: null };
  const back = plugs
    .filter(cutByApp)
    .filter((plug) => now - (plug.command?.createdAt ?? now) >= MIN_OFF_SECONDS)
    .filter((plug) => recentPeakVa + (plug.command?.shedW ?? 0) <= limitVa * RECOVER_SHARE)
    // The one cut longest ago first.
    .sort((a, b) => (a.command?.createdAt ?? 0) - (b.command?.createdAt ?? 0))[0];
  return { off: [], on: back?.id ?? null };
}

/** The contracted power today (VA), from the household's tariff; null without one. */
async function contractedVa(sql: Sql, householdId: string, now: number): Promise<number | null> {
  const today = lisbonDate(now);
  const tariff = (await listTariffs(sql, householdId))
    .filter((item) => item.validFrom <= today)
    .at(-1);
  return tariff?.powerVa ?? null;
}

/**
 * After a house's Shelly sent its minutes: `latest` is its newest minute
 * stored now (start and peak). Nothing is read when the household has no
 * sheddable plug. Returns the orders made, for the fast channel (plug-link/).
 */
export async function shedAfterIngest(
  sql: Sql,
  device: Device,
  latest: { ts: number; channel: number; peakVa: number },
  now: number,
): Promise<{ deviceId: string; id: number; turnOn: boolean }[]> {
  if (device.role !== 'house' || latest.ts < now - RECENT_SECONDS) return [];
  const plugs = await sheddablePlugs(sql, device.householdId);
  if (plugs.length === 0) return [];
  const cut = plugs.some(cutByApp);
  const contracted = await contractedVa(sql, device.householdId, now);
  if (contracted === null) return [];
  const limitVa = Math.floor(contracted * SHED_FACTOR);
  if (latest.peakVa <= limitVa && !cut) return [];
  const recent =
    latest.peakVa > limitVa
      ? null
      : await peakSince(
          sql,
          device.householdId,
          device.id,
          latest.channel,
          now - RECOVER_WINDOW_SECONDS,
        );
  const decision = decideShed(latest.peakVa, recent, limitVa, plugs, now);
  const orders: { deviceId: string; id: number; turnOn: boolean }[] = [];
  for (const { id, powerW } of decision.off) {
    const ordered = await orderSwitch(
      sql,
      device.householdId,
      id,
      { turnOn: false, source: 'auto', peakVa: latest.peakVa, shedW: powerW },
      now,
    );
    if (ordered) orders.push({ deviceId: id, id: ordered.id, turnOn: false });
  }
  if (decision.on) {
    const ordered = await orderSwitch(
      sql,
      device.householdId,
      decision.on,
      { turnOn: true, source: 'auto' },
      now,
    );
    if (ordered) orders.push({ deviceId: decision.on, id: ordered.id, turnOn: true });
  }
  return orders;
}
