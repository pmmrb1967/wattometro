// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The plugs' and circuits' power over a Lisbon day (src/nilm/plug-check.ts):
 * their per-second values when they send them (seconds-cache.ts keeps them),
 * with their steady minutes, which the server keeps without seconds
 * (server/src/ingest.ts), at their average; otherwise their minutes (GET
 * /v1/power/minutes: each minute's peak). What came from the minutes, for days
 * that are over, is kept in memory for the page's life: a day is 1440 rows
 * read from D1.
 */
import { isHouseMeter } from '../domain/device-role';
import { nextDate, startOfLisbonDay, type LocalDate } from '../lib/time';
import type { PlugTrace } from '../nilm/plug-check';
import { decodeSecondsRecords, MISSING, toSeries } from '../nilm/series';
import { fetchMinutesWithoutSeconds, type Device } from './api';
import { shellyName } from './meters';
import { loadDaySeconds, SETTLED_SECONDS } from './seconds-cache';

/** The meters of the plugs and circuits among `meters` (E-Redes and the house's left out). */
export function plugMeters(
  meters: readonly { meter: string }[] | null,
  devices: readonly Device[],
): string[] {
  return (meters ?? [])
    .map((item) => item.meter)
    .filter((meter) => meter !== 'eredes' && !isHouseMeter(meter, devices));
}

const minuteTraces = new Map<string, PlugTrace>();
const steadyMinutes = new Map<string, [number, number, number][]>();

/** The day's minutes without seconds, kept once the day is over. */
async function minutesOf(
  key: string,
  meter: string,
  from: number,
  to: number,
): Promise<[number, number, number][] | null> {
  const kept = steadyMinutes.get(key);
  if (kept) return kept;
  const minutes = await fetchMinutesWithoutSeconds(meter, from, to);
  if (!minutes.ok) return null;
  if (Date.now() / 1000 >= to + SETTLED_SECONDS) steadyMinutes.set(key, minutes.minutes);
  return minutes.minutes;
}

async function loadTrace(
  household: string,
  meter: string,
  name: string,
  day: LocalDate,
): Promise<PlugTrace | null> {
  const from = startOfLisbonDay(day);
  const to = startOfLisbonDay(nextDate(day));
  const seconds = await loadDaySeconds(household, meter, day);
  if (!seconds.ok) return null;
  const records = decodeSecondsRecords(seconds.records);
  const key = `${household}|${meter}|${day}`;
  if (records.length > 0) {
    const power = toSeries(records, from, to).power;
    // A steady minute: every second at the minute's average.
    for (const [ts, , avg] of (await minutesOf(key, meter, from, to)) ?? []) {
      const first = ts - from;
      if (first < 0 || first + 60 > power.length) continue;
      for (let second = first; second < first + 60; second++) {
        if (power[second] === MISSING) power[second] = avg;
      }
    }
    return { meter, name, start: from, stepS: 1, power };
  }
  const kept = minuteTraces.get(key);
  if (kept) return kept;
  const minutes = await fetchMinutesWithoutSeconds(meter, from, to);
  if (!minutes.ok) return null;
  const power = new Int32Array((to - from) / 60).fill(MISSING);
  for (const [ts, watts] of minutes.minutes) {
    const slot = Math.floor((ts - from) / 60);
    if (slot >= 0 && slot < power.length) power[slot] = watts;
  }
  const trace: PlugTrace = { meter, name, start: from, stepS: 60, power };
  if (Date.now() / 1000 >= to + SETTLED_SECONDS) minuteTraces.set(key, trace);
  return trace;
}

/** Each plug's trace for the day; a plug that could not be read is left out. */
export async function loadPlugTraces(
  household: string,
  meters: readonly string[],
  devices: readonly Device[],
  day: LocalDate,
): Promise<PlugTrace[]> {
  const traces = await Promise.all(
    meters.map((meter) => loadTrace(household, meter, shellyName(meter, devices), day)),
  );
  return traces.filter((trace): trace is PlugTrace => trace !== null);
}
