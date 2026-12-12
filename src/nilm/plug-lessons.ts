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
import { labelKey, type CycleCheck, type PlugDay } from './plug-check';

/** The device of a meter `device:channel`. */
const deviceOf = (meter: string) => meter.slice(0, meter.lastIndexOf(':'));

/** What the user said was on the plug that saw the cycle start, or null. */
export function plugLabelOf(
  cycle: Pick<Cycle, 'start' | 'end'>,
  check: CycleCheck | undefined,
  labels: readonly PlugLabel[],
): PlugLabel | null {
  if (check?.kind !== 'confirmed') return null;
  return labelOfUse(labels, deviceOf(check.meter), { start: cycle.start, end: cycle.end });
}

/**
 * The names with what the user said as the truth: a cycle a plug saw while
 * the user said X was on it is X, whatever its duration (the plug saw it); one
 * that no appliance X fits yet is left unnamed until it is learnt (never the
 * name of another appliance of a like power).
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
    const original = found && appliances.find((appliance) => appliance.id === found.id);
    if (original) result.set(cycle.start, original);
    else result.delete(cycle.start);
  }
  return result;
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
 * durations). One per name: learning it may make the others fit.
 */
export function plugLessons(
  days: readonly Pick<PlugDay, 'cycles' | 'byCycle'>[],
  labels: readonly PlugLabel[],
  appliances: readonly Appliance[],
): PlugLesson[] {
  const lessons = new Map<string, PlugLesson>();
  if (labels.length === 0) return [];
  for (const day of days) {
    for (const cycle of day.cycles) {
      const said = plugLabelOf(cycle, day.byCycle.get(cycle.start), labels);
      if (!said) continue;
      const key = labelKey(said.label);
      if (lessons.has(key)) continue;
      const fits = appliances.some(
        (appliance) => labelKey(appliance.label) === key && fitsAppliance(cycle, appliance),
      );
      if (!fits)
        lessons.set(key, { label: said.label, descriptor: describeCycle(cycle), at: cycle.start });
    }
  }
  return [...lessons.values()];
}
