// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The wiring up to each plug (docs/shelly.md, "Ligação até à tomada"). When an
 * appliance on a plug draws a current I, the voltage at the plug drops by I ×
 * (the grid's resistance + the wiring's from the board to the plug); the house
 * meter, at the board, sees only the first. So the plug's voltage minus the
 * house's, with the plug drawing and without, differs by I × the wiring's
 * resistance (both conductors, plus plugs, sockets and joints on the way). The
 * grid's own changes are seen by both and cancel out.
 *
 * Measured on 2026-12-11 to 13: the two meters differ by a steady 2.1–2.2 V
 * with the plug idle (their calibration), and the heater's 6.3 A takes
 * 3.4 V more at its plug: 0.54 Ω, the same within 0.02 Ω in every use.
 *
 * A resistance that rises over the weeks can be a loose plug, a poor
 * extension or a joint heating up. The thresholds are the app's, not a
 * regulation's.
 */

import type { LocalDate } from '../lib/time';
import { addDays } from './consumption';

/** A minute counts as a use with a steady power of at least this... */
export const STEADY_MIN_W = 300;
/** ...whose spread (max - min) is at most 1/STEADY_SPREAD of its peak. */
export const STEADY_SPREAD = 20;
/** A day counts with at least this many minutes of each kind. */
export const MIN_ON_MINUTES = 3;
export const MIN_IDLE_MINUTES = 30;
/** Days the usual resistance is taken from, before the recent ones. */
export const BASELINE_DAYS = 30;
/** The recent days, pooled, compared with the usual. */
export const RECENT_DAYS = 7;
/** Rising: at least this share above the usual, and at least RISE_MIN_MOHM. */
export const RISE_SHARE = 0.2;
export const RISE_MIN_MOHM = 100;

export interface WiringDay {
  deviceId: string;
  /** Lisbon date. */
  day: LocalDate;
  idleMinutes: number;
  /** The plug's voltage minus the house's, summed over the idle minutes, dV. */
  idleDvSum: number;
  onMinutes: number;
  onDvSum: number;
  /** The plug's current, summed over the steady minutes, mA. */
  onMaSum: number;
}

export interface Wiring {
  /** Milliohms. */
  resistanceMohm: number;
  /** The average current it was measured with, mA. */
  currentMa: number;
  /** How much more the voltage drops at the plug than at the board, at that current, mV. */
  dropMv: number;
  onMinutes: number;
}

/** Days pooled into one measure; null without enough minutes of each kind. */
export function measureWiring(days: readonly WiringDay[]): Wiring | null {
  let idleMinutes = 0;
  let onMinutes = 0;
  let onMaSum = 0;
  let dropDvSum = 0;
  for (const day of days) {
    if (day.idleMinutes < MIN_IDLE_MINUTES || day.onMinutes < 1) continue;
    idleMinutes += day.idleMinutes;
    onMinutes += day.onMinutes;
    onMaSum += day.onMaSum;
    // Each day against its own idle level (the meters drift a little over the weeks).
    dropDvSum += (day.onMinutes * day.idleDvSum) / day.idleMinutes - day.onDvSum;
  }
  if (onMinutes < MIN_ON_MINUTES || idleMinutes < MIN_IDLE_MINUTES || onMaSum <= 0) return null;
  // R = ΔV / I: dV × 100 000 / mA is mΩ.
  const resistanceMohm = Math.max(0, Math.round((dropDvSum * 100_000) / onMaSum));
  const currentMa = Math.round(onMaSum / onMinutes);
  return {
    resistanceMohm,
    currentMa,
    dropMv: Math.round((resistanceMohm * currentMa) / 1000),
    onMinutes,
  };
}

export interface PlugWiring {
  deviceId: string;
  /** The last RECENT_DAYS with uses, pooled. */
  recent: Wiring | null;
  /** The BASELINE_DAYS before them; null when there were none. */
  usual: Wiring | null;
  rising: boolean;
  /** Each day's own measure, oldest first (the days with enough minutes). */
  byDay: { day: LocalDate; wiring: Wiring }[];
}

/** Each plug's wiring from its days (any order); `today` is the Lisbon date. */
export function plugWiring(days: readonly WiringDay[], today: LocalDate): PlugWiring[] {
  const byDevice = new Map<string, WiringDay[]>();
  for (const day of days) {
    const list = byDevice.get(day.deviceId) ?? [];
    list.push(day);
    byDevice.set(day.deviceId, list);
  }
  const recentFrom = addDays(today, -RECENT_DAYS);
  const usualFrom = addDays(recentFrom, -BASELINE_DAYS);
  return [...byDevice.entries()].map(([deviceId, list]) => {
    const sorted = [...list].sort((a, b) => a.day.localeCompare(b.day));
    const recent = measureWiring(sorted.filter((day) => day.day >= recentFrom));
    const usual = measureWiring(
      sorted.filter((day) => day.day >= usualFrom && day.day < recentFrom),
    );
    const rising =
      recent !== null &&
      usual !== null &&
      recent.resistanceMohm - usual.resistanceMohm >=
        Math.max(RISE_MIN_MOHM, usual.resistanceMohm * RISE_SHARE);
    const byDay = sorted.flatMap((day) => {
      const wiring = measureWiring([day]);
      return wiring ? [{ day: day.day, wiring }] : [];
    });
    return { deviceId, recent, usual, rising, byDay };
  });
}
