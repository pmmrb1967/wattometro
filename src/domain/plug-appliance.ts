// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Another appliance on a plug (docs/shelly.md, "Aparelho da tomada"): the user
 * may say what is plugged into a plug (one or more appliance names: a heater's
 * two levels); a use of that plug whose power fits none of them means
 * something else was plugged in. Pure, for the Cron (server/src/plug-appliance.ts)
 * and its tests.
 *
 * A use is a run of minutes at MIN_USE_W or more (a thermostat's pauses of up
 * to MAX_PAUSE_MIN inside), of at least MIN_USE_MIN minutes: a charger's
 * standby or a short start says nothing. A minute whose peak leaves the
 * run's power (beyond the fit's margin) starts another use: the heater
 * unplugged and the airfryer plugged in a minute later are two. Its power is the median of its
 * minutes' peaks, which for a resistive load cycling on its thermostat is the
 * power when on. It fits an appliance within FIT_SHARE (or MIN_FIT_W): the
 * plug measures at its own voltage, the appliance was learnt at 230 V by the
 * house's Shelly (as src/nilm/plug-check.ts allows).
 */

/** Below this a plug is idle or on standby. */
export const MIN_USE_W = 30;
/** A use shorter than this is not judged. */
export const MIN_USE_MIN = 3;
/** Minutes below MIN_USE_W kept inside a use. */
export const MAX_PAUSE_MIN = 3;
export const FIT_SHARE = 0.15;
export const MIN_FIT_W = 25;

export interface PlugMinute {
  ts: number;
  /** The minute's highest power, W. */
  peakW: number;
  /** Its average, W. */
  avgW: number;
}

export interface PlugUse {
  start: number;
  /** The end of its last minute at MIN_USE_W or more. */
  end: number;
  powerW: number;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : Math.round(((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2);
};

/** The uses among minutes in time order. */
export function plugUsesOf(minutes: readonly PlugMinute[]): PlugUse[] {
  const uses: PlugUse[] = [];
  let run: PlugMinute[] = [];
  const close = () => {
    if (run.length >= MIN_USE_MIN) {
      const last = run.at(-1) as PlugMinute;
      uses.push({
        start: (run[0] as PlugMinute).ts,
        end: last.ts + 60,
        powerW: median(run.map((minute) => minute.peakW)),
      });
    }
    run = [];
  };
  for (const minute of minutes) {
    if (minute.avgW < MIN_USE_W && minute.peakW < MIN_USE_W) continue;
    const last = run.at(-1);
    if (last && minute.ts - last.ts > (MAX_PAUSE_MIN + 1) * 60) close();
    else if (last && !fitsAppliance(minute.peakW, [median(run.map((item) => item.peakW))])) close();
    run.push(minute);
  }
  close();
  return uses;
}

/** Whether a power fits one of the appliance powers (W at 230 V). */
export function fitsAppliance(powerW: number, appliancesW: readonly number[]): boolean {
  return appliancesW.some(
    (expected) => Math.abs(powerW - expected) <= Math.max(MIN_FIT_W, expected * FIT_SHARE),
  );
}

/** The powers the named appliances draw: each one's power and the powers of its states. */
export function appliancePowers(
  labels: readonly string[],
  appliances: readonly { label: string; powerW: number; statesW: readonly number[] }[],
): number[] {
  const wanted = new Set(labels.map((label) => label.trim().toLocaleLowerCase('pt')));
  return appliances
    .filter((appliance) => wanted.has(appliance.label.trim().toLocaleLowerCase('pt')))
    .flatMap((appliance) => [appliance.powerW, ...appliance.statesW]);
}

export type PlugVerdict =
  /** The latest use is another appliance's: since when, and its power. */
  | { kind: 'other'; since: number; powerW: number }
  /** The latest use is the plug's own appliance again. */
  | { kind: 'own'; at: number }
  /** No use to judge. */
  | { kind: 'none' };

/** What the latest use says (null powers: nothing known to compare with, so nothing to say). */
export function judgePlug(
  minutes: readonly PlugMinute[],
  appliancesW: readonly number[],
): PlugVerdict {
  if (appliancesW.length === 0) return { kind: 'none' };
  const latest = plugUsesOf(minutes).at(-1);
  if (!latest) return { kind: 'none' };
  return fitsAppliance(latest.powerW, appliancesW)
    ? { kind: 'own', at: latest.start }
    : { kind: 'other', since: latest.start, powerW: latest.powerW };
}
