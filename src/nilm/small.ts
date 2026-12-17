// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The small consumptions of a day put together (asked by the user,
 * 2026-12-17): groups under SMALL_W with no name are near the detector's
 * floor (MIN_STEP_W, 30 W) and the house's own noise, and mostly what stays on
 * or in standby (router, television, fridge) switching a little, many times a
 * night. One card holds them all, each use on a line with its power.
 */
import { lisbonParts, type EpochSeconds } from '../lib/time';
import type { Cycle } from './cycles';
import type { CycleGroup } from './summary';

/** Unnamed groups under this go together. */
export const SMALL_W = 50;
/** Uses that start before this Lisbon hour are of the night. */
export const NIGHT_END_HOUR = 7;

export interface SmallConsumption {
  /** The groups put together, as they were (each can still be named). */
  groups: CycleGroup[];
  /** Their cycles, in time order. */
  cycles: Cycle[];
  /** The groups' energy added up (each already counts overlapping cycles once), Wh. */
  energyWh: number;
  /** Of the cycles, those that started in the night (before NIGHT_END_HOUR). */
  night: number;
}

export function isSmallGroup(group: Pick<CycleGroup, 'powerW'>): boolean {
  return Math.abs(group.powerW) < SMALL_W;
}

/** Whether a moment is in the night (from midnight to NIGHT_END_HOUR, Lisbon). */
export function inTheNight(ts: EpochSeconds): boolean {
  return lisbonParts(ts).hour < NIGHT_END_HOUR;
}

/**
 * The groups split: the small ones with no name together, the rest as they
 * are. `named`: whether a group has an appliance's name (groupAppliance);
 * a named group stays on its own, whatever its power. null when there are no
 * small ones.
 */
export function splitSmall<T extends { group: CycleGroup }>(
  items: readonly T[],
  named: (group: CycleGroup) => boolean,
): { rest: T[]; small: SmallConsumption | null } {
  const rest: T[] = [];
  const groups: CycleGroup[] = [];
  for (const item of items) {
    if (isSmallGroup(item.group) && !named(item.group)) groups.push(item.group);
    else rest.push(item);
  }
  if (groups.length === 0) return { rest, small: null };
  const cycles = groups.flatMap((group) => group.cycles).sort((a, b) => a.start - b.start);
  return {
    rest,
    small: {
      groups: [...groups].sort((a, b) => a.powerW - b.powerW),
      cycles,
      energyWh: groups.reduce((sum, group) => sum + group.energyWh, 0),
      night: cycles.filter((cycle) => inTheNight(cycle.start)).length,
    },
  };
}
