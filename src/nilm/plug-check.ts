// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The plugs and circuits measuring one appliance (src/domain/device-role.ts)
 * as the truth for what the house's Shelly recognised: a cycle found in the
 * house's seconds is confirmed by a plug when, at the cycle's start, that
 * plug's power rose by about the cycle's power. And a plug's uses the house
 * did not see are told apart, so the user knows what the app missed.
 *
 * A plug's trace has its per-second values (the kitchen) or only its minutes
 * (the heater, sent with --no-seconds: GET /v1/power/minutes gives each
 * minute's peak, which for a resistive load is its power). With minutes, a
 * cycle shorter than two whole minutes cannot be judged.
 *
 * The rise is the median of the plug's power just after the start minus just
 * before (the house's own steps are matched the same way: matchToleranceW in
 * cycles.ts), with 15 % more room: the plug and the house's Shelly measure
 * through different hardware.
 */
import type { EpochSeconds } from '../lib/time';
import { classify, type Appliance } from './appliances';
import { matchToleranceW, type Cycle } from './cycles';
import { MIN_STEP_W } from './events';
import { MISSING } from './series';
import {
  closePlugged,
  type PlugLabel,
  type PlugSignature,
  type PlugUsesSeen,
} from '../domain/plug-labels';

/** One plug's (or circuit's) power over a day, one slot per `stepS` seconds. */
export interface PlugTrace {
  /** Its meter id (`device_id:channel`). */
  meter: string;
  /** Its name, as the user gave it. */
  name: string;
  start: EpochSeconds;
  /** 1 for per-second values, 60 for minutes only. */
  stepS: 1 | 60;
  /** Active power, W; MISSING where nothing came. */
  power: Int32Array;
}

/** Seconds looked at before and after a step, with per-second values. */
const WINDOW_S = 8;
/** Seconds skipped after the step: an appliance's start-up surge. */
const SETTLE_S = 2;
/** Extra room over matchToleranceW: two meters, two calibrations. */
const SHARE_TOLERANCE = 0.15;
/** A plug at or above this is on (the house's own detector floor). */
export const PLUG_ON_W = MIN_STEP_W;
/**
 * Off for this long or less inside a use: an airfryer's pause between pulses,
 * not the end of the use. Longer, and the use is over (and what the user said
 * was plugged in with it: src/domain/plug-labels.ts, closePlugged).
 */
export const USE_GAP_S = 60;
/** Below this the plug draws nothing (an airfryer's fan between pulses, ~18 W, stays above). */
const OFF_W = 5;
/** After drawing nothing, a power this many times higher or lower is another appliance. */
const OTHER_RATIO = 3;
/** On-seconds needed to judge the power after drawing nothing (a motor's start is shorter). */
const JUDGE_S = 10;
/** Uses shorter than this are not reported as missed (a kettle top-up, a mixer's burst). */
const MIN_USE_S = 60;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[middle] as number)
    : Math.round(((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2);
}

/** The median of the trace's slots wholly inside [from, to); null when none has a value. */
export function plugLevel(trace: PlugTrace, from: EpochSeconds, to: EpochSeconds): number | null {
  const first = Math.max(0, Math.ceil((from - trace.start) / trace.stepS));
  const last = Math.min(trace.power.length, Math.floor((to - trace.start) / trace.stepS));
  const values: number[] = [];
  for (let slot = first; slot < last; slot++) {
    const watts = trace.power[slot] as number;
    if (watts !== MISSING) values.push(watts);
  }
  return median(values);
}

/** How much the plug's power rose at the cycle's start; null when it cannot tell. */
export function plugRiseW(trace: PlugTrace, cycle: Pick<Cycle, 'start' | 'end'>): number | null {
  let before: number | null;
  let after: number | null;
  if (trace.stepS === 1) {
    const on = cycle.end - cycle.start - SETTLE_S;
    if (on < 3) return null;
    before = plugLevel(trace, cycle.start - WINDOW_S, cycle.start);
    after = plugLevel(
      trace,
      cycle.start + SETTLE_S,
      cycle.start + SETTLE_S + Math.min(WINDOW_S, on),
    );
  } else {
    // The whole minute before the one it started in, and the whole minute after.
    const minute = cycle.start - (cycle.start % 60);
    if (cycle.end < minute + 120) return null;
    before = plugLevel(trace, minute - 60, minute);
    after = plugLevel(trace, minute + 60, minute + 120);
  }
  return before === null || after === null ? null : after - before;
}

/**
 * Whether a rise is the cycle's own power: within the larger of the step
 * tolerance and SHARE_TOLERANCE, and at least half of it. The detector's 30 W
 * is nearly all of a small cycle: on 17/12/2026 the kitchen plug, rising 0–5 W,
 * "confirmed" the house's 33 W cycles as the Pizza Maker plugged into it.
 */
export function risesBy(riseW: number, cycleW: number): boolean {
  const tolerance = Math.max(matchToleranceW(cycleW), Math.abs(cycleW) * SHARE_TOLERANCE);
  return Math.abs(riseW - cycleW) <= tolerance && Math.abs(riseW) * 2 >= Math.abs(cycleW);
}

/**
 * `judgedBy`: the meters of the plugs that could tell (they had values, and
 * a minutes-only plug a cycle long enough); a plug that could not says
 * nothing either way. A ten-second kettle is judged by the kitchen's seconds
 * but not by the heater's minutes: it is not counted against the heater.
 */
export type CycleCheck =
  /** A plug saw it start: the appliance is on that plug. */
  | { kind: 'confirmed'; meter: string; name: string; plugW: number; judgedBy: string[] }
  /** The plugs that could tell were quiet then: it is not on them. */
  | { kind: 'elsewhere'; judgedBy: string[] }
  /** No plug could tell (no values, too short for minutes). */
  | { kind: 'unknown'; judgedBy: string[] };

export function checkCycle(cycle: Cycle, traces: readonly PlugTrace[]): CycleCheck {
  const judgedBy: string[] = [];
  let confirmed: { trace: PlugTrace; rise: number } | null = null;
  for (const trace of traces) {
    const rise = plugRiseW(trace, cycle);
    if (rise === null) continue;
    judgedBy.push(trace.meter);
    if (!confirmed && risesBy(rise, cycle.powerW)) confirmed = { trace, rise };
  }
  if (confirmed) {
    const { trace, rise } = confirmed;
    return { kind: 'confirmed', meter: trace.meter, name: trace.name, plugW: rise, judgedBy };
  }
  return judgedBy.length > 0 ? { kind: 'elsewhere', judgedBy } : { kind: 'unknown', judgedBy: [] };
}

export interface PlugUse {
  meter: string;
  name: string;
  start: EpochSeconds;
  end: EpochSeconds;
  /** Median power while on, W. */
  powerW: number;
}

/** A run of slots at or above PLUG_ON_W, and how the plug was just before it. */
interface Burst {
  first: number;
  last: number;
  values: number[];
  /** Slots since the previous burst's last on-slot (Infinity for the first). */
  gapSlots: number;
  /** The plug drew nothing (below OFF_W) between the two bursts. */
  wentOff: boolean;
}

function burstsOf(trace: PlugTrace, from = 0, to = trace.power.length): Burst[] {
  const bursts: Burst[] = [];
  let current: Burst | null = null;
  let lastOn = -Infinity;
  let wentOff = false;
  for (let slot = from; slot < to; slot++) {
    const watts = trace.power[slot] as number;
    if (watts === MISSING || watts < PLUG_ON_W) {
      if (current) {
        bursts.push(current);
        current = null;
      }
      if (watts !== MISSING && watts < OFF_W) wentOff = true;
      continue;
    }
    if (!current) {
      current = { first: slot, last: slot, values: [], gapSlots: slot - lastOn, wentOff };
      wentOff = false;
    }
    current.last = slot;
    current.values.push(watts);
    lastOn = slot;
  }
  if (current) bursts.push(current);
  return bursts;
}

const ratio = (a: number, b: number) => Math.max(a, b) / Math.max(1, Math.min(a, b));

/**
 * The plug's uses: runs at or above PLUG_ON_W, pauses up to USE_GAP_S kept
 * inside. A use also ends where the plug drew nothing and came back at a power
 * OTHER_RATIO times higher or lower: an appliance swapped for another (with
 * per-second values only; minutes average too much).
 */
export function plugUses(trace: PlugTrace): PlugUse[] {
  const uses: PlugUse[] = [];
  let first: number | null = null;
  let last = 0;
  let values: number[] = [];
  const close = () => {
    if (first === null) return;
    const from = trace.start + first * trace.stepS;
    const end = trace.start + (last + 1) * trace.stepS;
    if (end - from >= MIN_USE_S) {
      uses.push({
        meter: trace.meter,
        name: trace.name,
        start: from,
        end,
        powerW: median(values) as number,
      });
    }
    first = null;
    values = [];
  };
  for (const burst of burstsOf(trace)) {
    const together =
      first !== null &&
      (burst.gapSlots - 1) * trace.stepS <= USE_GAP_S &&
      !(
        trace.stepS === 1 &&
        burst.wentOff &&
        burst.values.length >= JUDGE_S &&
        ratio(median(values) as number, median(burst.values) as number) > OTHER_RATIO
      );
    if (!together) {
      close();
      first = burst.first;
    }
    last = burst.last;
    values.push(...burst.values);
  }
  close();
  return uses;
}

/**
 * What a use looked like on the plug, to know the appliance again next time
 * (src/nilm/plug-recognise.ts): its median power while on, its 90th
 * percentile, and the rhythm of its pulses when they are regular (a
 * thermostat's), with per-second values only.
 */
export function signatureOfUse(
  trace: PlugTrace,
  use: Pick<PlugUse, 'start' | 'end'>,
): PlugSignature {
  const from = Math.max(0, Math.floor((use.start - trace.start) / trace.stepS));
  const to = Math.min(trace.power.length, Math.ceil((use.end - trace.start) / trace.stepS));
  const bursts = burstsOf(trace, from, to);
  const values = bursts.flatMap((burst) => burst.values).sort((a, b) => a - b);
  return {
    powerW: median(values) ?? 0,
    peakW: values[Math.min(values.length - 1, Math.floor(values.length * 0.9))] ?? 0,
    periodS: trace.stepS === 1 ? rhythmOf(bursts) : null,
  };
}

/**
 * The peak (signatureOfUse's 90th percentile) of the plug's use going on at
 * `at` (from a little before it, as checkDay's missed uses), by meter; null
 * when the plug had no use then. One plug's traces of several days are looked
 * at together.
 */
export function plugUsePeaks(
  traces: readonly PlugTrace[],
): (meter: string, at: EpochSeconds) => number | null {
  const uses = traces.flatMap((trace) =>
    plugUses(trace).map((use) => ({ use, trace, peakW: null as number | null })),
  );
  return (meter, at) => {
    const found = uses.find(
      ({ use }) => use.meter === meter && at >= use.start - MISSED_LEAD_S && at < use.end,
    );
    if (!found) return null;
    found.peakW ??= signatureOfUse(found.trace, found.use).peakW;
    return found.peakW;
  };
}

/** Pulses: at least this many, each interval within RHYTHM_TOLERANCE of their median. */
const RHYTHM_PULSES = 4;
const RHYTHM_TOLERANCE = 0.35;
/** Bursts closer than this are one pulse (a dip of a second or two). */
const PULSE_MERGE_SLOTS = 3;

/** The seconds from one pulse's start to the next, when regular; null otherwise. */
function rhythmOf(bursts: readonly Burst[]): number | null {
  const starts: number[] = [];
  for (const burst of bursts) {
    if (starts.length > 0 && burst.gapSlots <= PULSE_MERGE_SLOTS) continue;
    starts.push(burst.first);
  }
  if (starts.length < RHYTHM_PULSES) return null;
  const intervals = starts.slice(1).map((start, index) => start - (starts[index] as number));
  const typical = median(intervals) as number;
  const regular = intervals.filter(
    (interval) => Math.abs(interval - typical) <= typical * RHYTHM_TOLERANCE,
  ).length;
  return regular >= intervals.length * 0.75 ? typical : null;
}

/** The device of a meter `device:channel`. */
export const deviceOfMeter = (meter: string) => meter.slice(0, meter.lastIndexOf(':'));

/** Up to when a trace has data: the end of its last slot with a value. */
export function traceUntil(trace: PlugTrace): EpochSeconds {
  for (let slot = trace.power.length - 1; slot >= 0; slot--) {
    if (trace.power[slot] !== MISSING) return trace.start + (slot + 1) * trace.stepS;
  }
  return trace.start;
}

/**
 * What was said plugged in, ended with its use (closePlugged), from the plugs'
 * traces: one plug's traces of several days are taken together.
 */
export function closeByTraces(
  labels: readonly PlugLabel[],
  traces: readonly PlugTrace[],
): PlugLabel[] {
  const seen = new Map<string, PlugUsesSeen & { uses: PlugUse[] }>();
  for (const trace of [...traces].sort((a, b) => a.start - b.start)) {
    const deviceId = deviceOfMeter(trace.meter);
    const uses = plugUses(trace);
    const until = traceUntil(trace);
    const kept = seen.get(deviceId);
    if (kept) {
      kept.uses.push(...uses);
      kept.until = Math.max(kept.until, until);
    } else {
      seen.set(deviceId, { deviceId, uses, until, gapS: USE_GAP_S });
    }
  }
  return closePlugged(labels, [...seen.values()]);
}

/** A quarter hour, s. */
const QUARTER_S = 900;

/**
 * A use's energy by quarter hour (Wh, start of each quarter), from the
 * plug's own trace: what it cost, priced by period (appliance-cost.ts).
 * Watt-seconds summed whole, each quarter rounded once.
 */
export function quartersOfUse(
  trace: PlugTrace,
  use: Pick<PlugUse, 'start' | 'end'>,
): { ts: EpochSeconds; energyWh: number }[] {
  const wattSeconds = new Map<number, number>();
  const first = Math.max(0, Math.floor((use.start - trace.start) / trace.stepS));
  const last = Math.min(trace.power.length, Math.ceil((use.end - trace.start) / trace.stepS));
  for (let slot = first; slot < last; slot++) {
    const watts = trace.power[slot] as number;
    if (watts === MISSING || watts <= 0) continue;
    const at = trace.start + slot * trace.stepS;
    const quarter = at - (at % QUARTER_S);
    wattSeconds.set(quarter, (wattSeconds.get(quarter) ?? 0) + watts * trace.stepS);
  }
  return [...wattSeconds.entries()]
    .sort(([a], [b]) => a - b)
    .map(([ts, ws]) => ({ ts, energyWh: Math.round(ws / 3600) }));
}

export interface DayCheck {
  /** By cycle start, for the cycles of the day. */
  byCycle: Map<EpochSeconds, CycleCheck>;
  /** Plug uses no confirmed cycle started in (from a little before to its end). */
  missed: PlugUse[];
}

/** Lead before a use: the house's step can come a little before the plug's minute. */
const MISSED_LEAD_S = 90;

export function checkDay(cycles: readonly Cycle[], traces: readonly PlugTrace[]): DayCheck {
  const byCycle = new Map<EpochSeconds, CycleCheck>();
  for (const cycle of cycles) byCycle.set(cycle.start, checkCycle(cycle, traces));
  const confirmed = cycles.filter((cycle) => byCycle.get(cycle.start)?.kind === 'confirmed');
  const missed = traces
    .flatMap(plugUses)
    .filter(
      (use) =>
        !confirmed.some(
          (cycle) =>
            (byCycle.get(cycle.start) as { meter: string }).meter === use.meter &&
            cycle.start >= use.start - MISSED_LEAD_S &&
            cycle.start < use.end,
        ),
    )
    .sort((a, b) => a.start - b.start);
  return { byCycle, missed };
}

/** What the plugs said of some cycles (a group's, an appliance's): how many each confirmed. */
export interface PlugTally {
  meter: string;
  name: string;
  confirmed: number;
  /** Of the cycles, those this plug could judge (confirmed or elsewhere). */
  judged: number;
  /** Mean power the plug measured, and the app, over the confirmed cycles, W. */
  plugW: number;
  appW: number;
}

/**
 * Whether the plug saw most of the cycles it could judge: then the appliance
 * is on it. Fewer (3 of 6) means the app put under this name some cycles of
 * what is on that plug, of a similar power (a 1440 W heater under a 1400 W
 * kettle), not that the appliance is there.
 */
export function mostlyOnPlug(tally: Pick<PlugTally, 'confirmed' | 'judged'>): boolean {
  return tally.confirmed * 2 > tally.judged;
}

/** The plug that confirmed most of these cycles; null when none confirmed any. */
export function tallyCycles(
  cycles: readonly Pick<Cycle, 'start' | 'powerW'>[],
  byCycle: ReadonlyMap<EpochSeconds, CycleCheck>,
): PlugTally | null {
  const tallies = new Map<string, PlugTally & { plugSum: number; appSum: number }>();
  for (const cycle of cycles) {
    const check = byCycle.get(cycle.start);
    if (check?.kind !== 'confirmed') continue;
    const tally = tallies.get(check.meter) ?? {
      meter: check.meter,
      name: check.name,
      confirmed: 0,
      judged: 0,
      plugW: 0,
      appW: 0,
      plugSum: 0,
      appSum: 0,
    };
    tally.confirmed++;
    tally.plugSum += check.plugW;
    tally.appSum += cycle.powerW;
    tallies.set(check.meter, tally);
  }
  const best = [...tallies.values()].sort((a, b) => b.confirmed - a.confirmed)[0];
  if (!best) return null;
  const judged = cycles.filter((cycle) =>
    byCycle.get(cycle.start)?.judgedBy.includes(best.meter),
  ).length;
  return {
    meter: best.meter,
    name: best.name,
    confirmed: best.confirmed,
    judged,
    plugW: Math.round(best.plugSum / best.confirmed),
    appW: Math.round(best.appSum / best.confirmed),
  };
}

/** The key recent.ts adds named appliances up by. */
export const labelKey = (label: string) => label.trim().toLocaleLowerCase('pt');

/**
 * Over several days: each named appliance's tally (tallyCycles), by labelKey.
 * `names` is each day's cycles' appliance (classify, appliances.ts).
 */
export function tallyByLabel(
  days: readonly {
    cycles: readonly Cycle[];
    names: ReadonlyMap<EpochSeconds, { label: string }>;
    byCycle: ReadonlyMap<EpochSeconds, CycleCheck>;
  }[],
): Map<string, PlugTally> {
  const cycles = new Map<string, Cycle[]>();
  const checks = new Map<EpochSeconds, CycleCheck>();
  for (const day of days) {
    for (const cycle of day.cycles) {
      const named = day.names.get(cycle.start);
      const check = day.byCycle.get(cycle.start);
      if (!named || !check) continue;
      const key = labelKey(named.label);
      cycles.set(key, [...(cycles.get(key) ?? []), cycle]);
      checks.set(cycle.start, check);
    }
  }
  const tallies = new Map<string, PlugTally>();
  for (const [key, own] of cycles) {
    const tally = tallyCycles(own, checks);
    if (tally) tallies.set(key, tally);
  }
  return tallies;
}

/** One day's cycles, the appliance the app gave each, and what the plugs said of them. */
export interface PlugDay {
  cycles: readonly Cycle[];
  names: ReadonlyMap<EpochSeconds, Appliance>;
  byCycle: ReadonlyMap<EpochSeconds, CycleCheck>;
}

/**
 * Each plug's own appliances, by labelKey: the names whose cycles that plug
 * saw most of the times it could judge (mostlyOnPlug). The heater's plug owns
 * "Aquecedor 2R" (8 of 9), not "Chaleira" (3 of 6: the heater under the
 * kettle's name). A plug moved between appliances (the kitchen's) owns each
 * of them, as long as it saw most of its uses.
 */
export function plugOwners(days: readonly PlugDay[]): Map<string, Set<string>> {
  const counts = new Map<string, { confirmed: number; judged: number }>();
  for (const day of days) {
    for (const cycle of day.cycles) {
      const named = day.names.get(cycle.start);
      const check = day.byCycle.get(cycle.start);
      if (!named || !check) continue;
      for (const meter of check.judgedBy) {
        const at = `${meter}\n${labelKey(named.label)}`;
        const count = counts.get(at) ?? { confirmed: 0, judged: 0 };
        count.judged++;
        if (check.kind === 'confirmed' && check.meter === meter) count.confirmed++;
        counts.set(at, count);
      }
    }
  }
  const owners = new Map<string, Set<string>>();
  for (const [at, count] of counts) {
    if (count.confirmed === 0 || !mostlyOnPlug(count)) continue;
    const [meter, key] = at.split('\n') as [string, string];
    owners.set(meter, (owners.get(meter) ?? new Set()).add(key));
  }
  return owners;
}

/**
 * The names with the plugs as the truth: a cycle a plug saw start, named
 * after none of that plug's own appliances (or not named), becomes the one of
 * them it fits by power and shape, whatever its duration (the plug saw it,
 * and a heater's thermostat cycle can be shorter than any seen before) and
 * whether it pulses (the thermostat switching the heater calibrated steady on
 * and off). One that fits none keeps its name. The kettle's 1440 W cycles that the heater's
 * plug saw become "Aquecedor 2R".
 *
 * `assigned` (assignedPlugs): a name the user gave a plug is that plug's only.
 * A cycle loses it when another plug saw it start, or when that plug could
 * tell and was quiet; it then takes another name it fits, or none. On
 * 12/12/2026 the toaster on the kitchen plug, unknown to the app, came out as
 * the heater of QuartoPB; now it stays unnamed until the user names it.
 */
export function renameByPlugs(
  day: PlugDay,
  owners: ReadonlyMap<string, ReadonlySet<string>>,
  appliances: readonly Appliance[],
  assigned: ReadonlyMap<string, string> = new Map(),
): Map<EpochSeconds, Appliance> {
  const names = new Map(day.names);
  for (const cycle of day.cycles) {
    const check = day.byCycle.get(cycle.start);
    const named = names.get(cycle.start);
    const ruledOut = (label: string) => {
      const meter = assigned.get(labelKey(label));
      if (meter === undefined || !check) return false;
      if (check.kind === 'confirmed') return check.meter !== meter;
      return check.judgedBy.includes(meter);
    };
    const fits = (candidates: Appliance[], relaxed: boolean) => {
      const loose = relaxed
        ? candidates.map((appliance) => ({
            ...appliance,
            minDurationS: null,
            maxDurationS: null,
            pulsing: cycle.pulses !== undefined,
          }))
        : candidates;
      const found = classify([cycle], loose).get(cycle.start);
      return found && appliances.find((appliance) => appliance.id === found.id);
    };
    const wrong = named !== undefined && ruledOut(named.label);
    if (check?.kind === 'confirmed') {
      const own = owners.get(check.meter);
      if (!own && !wrong) continue;
      if (named && !wrong && own?.has(labelKey(named.label))) continue;
      const candidates = appliances.filter(
        (appliance) => own?.has(labelKey(appliance.label)) && !ruledOut(appliance.label),
      );
      const original = fits(candidates, true);
      if (original) names.set(cycle.start, original);
      else if (wrong) names.delete(cycle.start);
    } else if (wrong) {
      const original = fits(
        appliances.filter((appliance) => !ruledOut(appliance.label)),
        false,
      );
      if (original) names.set(cycle.start, original);
      else names.delete(cycle.start);
    }
  }
  return names;
}

/**
 * The plug of each name said on one in "O que está ligado"
 * (src/domain/plug-labels.ts), by labelKey: the meter `device:0`. A name said
 * on more than one plug has none. On 16/12/2026 the kitchen plug, judging every
 * small cycle of the night, saw 1 of 13 that the app called "Pizza Maker",
 * said plugged in there: the other 12 were not it.
 */
export function saidPlugs(
  labels: readonly Pick<PlugLabel, 'deviceId' | 'label'>[],
): Map<string, string> {
  const meters = new Map<string, string | null>();
  for (const label of labels) {
    const key = labelKey(label.label);
    const meter = `${label.deviceId}:0`;
    const known = meters.get(key);
    meters.set(key, known === undefined || known === meter ? meter : null);
  }
  const said = new Map<string, string>();
  for (const [key, meter] of meters) if (meter !== null) said.set(key, meter);
  return said;
}

/**
 * The plug of each name the user gave one (Definições › Dispositivos), by
 * labelKey: the meter `device:0`. A plug for several (none given) has none.
 * With `labels`, a name said on one plug only (saidPlugs) is that plug's too;
 * what was given in Definições wins.
 */
export function assignedPlugs(
  devices: readonly { id: string; applianceLabels?: readonly string[] | null }[],
  labels: readonly Pick<PlugLabel, 'deviceId' | 'label'>[] = [],
): Map<string, string> {
  const assigned = saidPlugs(labels);
  for (const device of devices) {
    for (const label of device.applianceLabels ?? [])
      assigned.set(labelKey(label), `${device.id}:0`);
  }
  return assigned;
}

/**
 * What the user said is plugged into each plug (Definições › Dispositivos,
 * src/domain/plug-appliance.ts) over what plugOwners worked out: the meter
 * `device:0` of each, with its names. A plug for several keeps what was seen,
 * less the names given to another plug.
 */
export function withPlugged(
  owners: ReadonlyMap<string, ReadonlySet<string>>,
  devices: readonly { id: string; applianceLabels?: readonly string[] | null }[],
): Map<string, Set<string>> {
  const assigned = assignedPlugs(devices);
  const result = new Map<string, Set<string>>();
  for (const [meter, own] of owners) {
    // A name the user gave another plug is not this one's, whatever it seemed to see.
    const kept = [...own].filter((key) => (assigned.get(key) ?? meter) === meter);
    if (kept.length > 0) result.set(meter, new Set(kept));
  }
  for (const device of devices) {
    if (!device.applianceLabels || device.applianceLabels.length === 0) continue;
    result.set(`${device.id}:0`, new Set(device.applianceLabels.map(labelKey)));
  }
  return result;
}
