// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * An appliance left on (docs/alerts.md, "Aparelho esquecido ligado"): a plug
 * that has drawn power for longer than the user chose for it (Definições ›
 * Dispositivos). The Cron follows each such plug's current use every 5
 * minutes from its last minutes (server/src/plug-left-on.ts), keeping only
 * where the use began and its last minute on the device, and tells it once.
 *
 * A use is the minutes at or above PLUG_ON_W, with pauses up to
 * LEFT_ON_PAUSE_S inside it: a heater's thermostat stops it for a few minutes
 * at a time, and the heater is still on.
 */
import { PLUG_ON_W } from '../nilm/plug-check';

/** A pause longer than this ends the use. */
export const LEFT_ON_PAUSE_S = 30 * 60;
/** The use is told only while it still draws: its last minute at most this old. */
export const LEFT_ON_FRESH_S = 10 * 60;
/** What the user may choose, in minutes (Definições › Dispositivos). */
export const LEFT_ON_CHOICES_MIN = [30, 60, 120, 180, 360] as const;
/** The server takes any whole number of minutes in this range. */
export const LEFT_ON_MIN_MIN = 10;
export const LEFT_ON_MAX_MIN = 24 * 60;

export interface LeftOnState {
  /** The current use's first minute, epoch s; null when none. */
  since: number | null;
  /** Its last minute on. */
  last: number | null;
  /** The start of the last use told (each use is told once). */
  told: number | null;
}

export const NO_USE: LeftOnState = { since: null, last: null, told: null };

export interface LeftOnTell {
  since: number;
  /** The power of its last minute, W. */
  powerW: number;
}

/**
 * The use after the plug's latest minutes (ordered by time; read again from
 * a window, so minutes already seen change nothing), and whether to tell it
 * now: on for at least `afterMin`, still drawing, and not told yet.
 */
export function followUse(
  state: LeftOnState,
  minutes: readonly { ts: number; avgW: number }[],
  now: number,
  afterMin: number,
): { state: LeftOnState; tell: LeftOnTell | null } {
  let { since, last } = state;
  let lastW = 0;
  for (const minute of minutes) {
    if (minute.avgW < PLUG_ON_W) continue;
    if (last !== null && minute.ts <= last) {
      // Seen before (or late, inside the use): only its power, if it is the last.
      if (minute.ts === last) lastW = minute.avgW;
      continue;
    }
    if (since === null || last === null || minute.ts - last > LEFT_ON_PAUSE_S) since = minute.ts;
    last = minute.ts;
    lastW = minute.avgW;
  }
  // Paused too long: the use is over.
  if (last !== null && now - last > LEFT_ON_PAUSE_S) {
    since = null;
    last = null;
  }
  const next: LeftOnState = { since, last, told: state.told };
  if (
    since === null ||
    last === null ||
    since === state.told ||
    now - last > LEFT_ON_FRESH_S ||
    last + 60 - since < afterMin * 60
  ) {
    return { state: next, tell: null };
  }
  return { state: { ...next, told: since }, tell: { since, powerW: lastW } };
}
