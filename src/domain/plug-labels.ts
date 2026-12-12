// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What was on a plug, and when (migration 0038, docs/shelly.md, "O que está
 * ligado"): the user says what is plugged in now, or names a use afterwards
 * ("o que era?"). A use of the plug is then that appliance's.
 */

export type PlugLabelKind = 'plugged' | 'use';

export interface PlugLabel {
  id: string;
  deviceId: string;
  kind: PlugLabelKind;
  start: number;
  /** null: still plugged in (kind 'plugged' only). */
  end: number | null;
  label: string;
}

/**
 * The name of a plug's use from `start` to `end`: a use the user named that
 * overlaps it (the one overlapping most), or else what was plugged in when it
 * started (the latest said). null: nobody said.
 */
export function labelOfUse(
  labels: readonly PlugLabel[],
  deviceId: string,
  use: { start: number; end: number },
): PlugLabel | null {
  let named: PlugLabel | null = null;
  let most = 0;
  let plugged: PlugLabel | null = null;
  for (const label of labels) {
    if (label.deviceId !== deviceId) continue;
    if (label.kind === 'use' && label.end !== null) {
      const overlap = Math.min(label.end, use.end) - Math.max(label.start, use.start);
      if (overlap > most) {
        most = overlap;
        named = label;
      }
    } else if (
      label.kind === 'plugged' &&
      label.start <= use.start &&
      (label.end === null || label.end > use.start) &&
      (!plugged || label.start > plugged.start)
    ) {
      plugged = label;
    }
  }
  return named ?? plugged;
}

/** What is plugged in at `at` (the latest said), or null. */
export function pluggedAt(
  labels: readonly PlugLabel[],
  deviceId: string,
  at: number,
): PlugLabel | null {
  let found: PlugLabel | null = null;
  for (const label of labels) {
    if (label.deviceId !== deviceId || label.kind !== 'plugged') continue;
    if (label.start > at || (label.end !== null && label.end <= at)) continue;
    if (!found || label.start > found.start) found = label;
  }
  return found;
}
