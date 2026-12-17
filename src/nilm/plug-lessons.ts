// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The plugs teach the appliances (docs/shelly.md, "O que está ligado", step 2):
 * a cycle of the house that a plug saw start, while the user said what was on
 * that plug (src/domain/plug-labels.ts), is that appliance. It takes that
 * name, and when the appliance of that name does not fit it yet, the app
 * learns it from the cycle as if the user had named it. The signature is the
 * house's view of the cycle (what the classification compares); the plug
 * vouches for the name.
 */
import { labelOfUse, type PlugLabel } from '../domain/plug-labels';
import {
  classify,
  describeCycle,
  fitsAppliance,
  type Appliance,
  type ApplianceDescriptor,
} from './appliances';
import type { Cycle } from './cycles';
import { SMALL_W } from './small';
import { deviceOfMeter, labelKey, type CycleCheck, type PlugDay } from './plug-check';

/**
 * A cycle under half the peak of the plug's use it started in is a piece of
 * that appliance (its lamp, its electronics, a thermostat caught mid-minute),
 * not the appliance: it is not learnt. On 16/12/2026 a 37 W cycle the kitchen
 * plug saw while the Pizza Maker (1 200 W) was on it became a "Pizza Maker"
 * of 37 W, and then named the house's small cycles of the night.
 */
export const LESSON_SHARE = 0.5;

/** What the user said was on the plug that saw the cycle start, or null. */
export function plugLabelOf(
  cycle: Pick<Cycle, 'start' | 'end'>,
  check: CycleCheck | undefined,
  labels: readonly PlugLabel[],
): PlugLabel | null {
  if (check?.kind !== 'confirmed') return null;
  return labelOfUse(labels, deviceOfMeter(check.meter), { start: cycle.start, end: cycle.end });
}

/**
 * The names with what the user said as the truth: a cycle a plug saw while
 * the user said X was on it is X, whatever its duration (the plug saw it). One
 * that no appliance X fits by power (a piece of it, LESSON_SHARE) is still X,
 * the appliance X of the closest power: its energy counts in X's day. One with
 * no appliance X yet is left unnamed until it is learnt (never the name of
 * another appliance of a like power).
 */
export function nameByPlugLabels(
  day: Pick<PlugDay, 'cycles' | 'byCycle'>,
  names: ReadonlyMap<number, Appliance>,
  labels: readonly PlugLabel[],
  appliances: readonly Appliance[],
): Map<number, Appliance> {
  const result = new Map(names);
  if (labels.length === 0) return result;
  for (const cycle of day.cycles) {
    const said = plugLabelOf(cycle, day.byCycle.get(cycle.start), labels);
    if (!said) continue;
    const key = labelKey(said.label);
    const candidates = appliances
      .filter((appliance) => labelKey(appliance.label) === key)
      .map((appliance) => ({
        ...appliance,
        minDurationS: null,
        maxDurationS: null,
        pulsing: cycle.pulses !== undefined,
      }));
    const found = classify([cycle], candidates).get(cycle.start);
    const original =
      (found && appliances.find((appliance) => appliance.id === found.id)) ??
      closestPower(
        cycle.powerW230,
        appliances.filter((appliance) => labelKey(appliance.label) === key),
      );
    if (original) result.set(cycle.start, original);
    else result.delete(cycle.start);
  }
  return result;
}

function closestPower(powerW: number, appliances: readonly Appliance[]): Appliance | undefined {
  let best: Appliance | undefined;
  for (const appliance of appliances) {
    if (!best || Math.abs(appliance.powerW - powerW) < Math.abs(best.powerW - powerW)) {
      best = appliance;
    }
  }
  return best;
}

export interface PlugLesson {
  label: string;
  descriptor: ApplianceDescriptor;
  /** The cycle's start: the same lesson is not given twice. */
  at: number;
}

/**
 * What to learn: for each name the user gave a plug, the first cycle that plug
 * saw under that name that no appliance of that name fits (power, shape and
 * durations). One per name: learning it may make the others fit. `peakAt`
 * (plugUsePeaks, plug-check.ts) is the peak of the plug's use at a moment: a
 * cycle under LESSON_SHARE of it is a piece of the appliance, not learnt. Nor
 * is one the plug had no use for (a blip of a few seconds), nor one under
 * SMALL_W, at the detector's floor: on 17/12/2026 a 6 s blip of 30 W on the
 * kitchen plug, while the Pizza Maker was said plugged in, became a "Pizza
 * Maker" of 30 W that named 22 small cycles of the house.
 */
export function plugLessons(
  days: readonly Pick<PlugDay, 'cycles' | 'byCycle'>[],
  labels: readonly PlugLabel[],
  appliances: readonly Appliance[],
  peakAt: (meter: string, at: number) => number | null,
): PlugLesson[] {
  const lessons = new Map<string, PlugLesson>();
  if (labels.length === 0) return [];
  for (const day of days) {
    for (const cycle of day.cycles) {
      const check = day.byCycle.get(cycle.start);
      const said = plugLabelOf(cycle, check, labels);
      if (!said || check?.kind !== 'confirmed') continue;
      const key = labelKey(said.label);
      if (lessons.has(key)) continue;
      if (Math.abs(cycle.powerW) < SMALL_W) continue;
      const peakW = peakAt(check.meter, cycle.start);
      if (peakW === null || Math.abs(cycle.powerW) < peakW * LESSON_SHARE) continue;
      const fits = appliances.some(
        (appliance) => labelKey(appliance.label) === key && fitsAppliance(cycle, appliance),
      );
      if (!fits)
        lessons.set(key, { label: said.label, descriptor: describeCycle(cycle), at: cycle.start });
    }
  }
  return [...lessons.values()];
}
