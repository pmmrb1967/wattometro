// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What was on a plug, and when (migration 0038, docs/shelly.md, "O que está
 * ligado"): the user says what is plugged in now, or names a use afterwards
 * ("o que era?"). A use of the plug is then that appliance's.
 *
 * What is said plugged in names one use only (asked by the user, 2026-12-16):
 * the one going on, or else the next, and ends with it, when the plug stops
 * for more than a minute or another appliance takes its place (plugUses,
 * src/nilm/plug-check.ts). The server keeps it open; closePlugged works out its
 * end from the plug's uses.
 */

export type PlugLabelKind = 'plugged' | 'use';

/** A use as the plug saw it (signatureOfUse, src/nilm/plug-check.ts). */
export interface PlugSignature {
  /** Median power while on, W. */
  powerW: number;
  /** 90th percentile of the power while on, W. */
  peakW: number;
  /** Seconds from one pulse to the next, when regular; null: no rhythm. */
  periodS: number | null;
}

export interface PlugLabel {
  id: string;
  deviceId: string;
  kind: PlugLabelKind;
  start: number;
  /** null: still plugged in (kind 'plugged' only). */
  end: number | null;
  label: string;
  /** What the named use looked like (kind 'use'; migration 0042); null: not kept. */
  signature: PlugSignature | null;
}

/**
 * The name of a plug's use from `start` to `end`: a use the user named that
 * overlaps it (the one overlapping most), or else what was said plugged in
 * during it (the latest said). null: nobody said. Pass the labels through
 * closePlugged first: an open one would name every use after it.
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
      label.start < use.end &&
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

/** What is said plugged in waits this long for a use; then nobody knows any more. */
export const PLUGGED_WAIT_S = 12 * 3600;

/** A plug's uses (plugUses) and the stretch of time they were looked for in. */
export interface PlugUsesSeen {
  deviceId: string;
  uses: readonly { start: number; end: number }[];
  /** Up to when the plug's data has come. */
  until: number;
  /** A pause longer than this ends a use (USE_GAP_S). */
  gapS: number;
}

/**
 * The labels with each 'plugged' one ended where its use ended: the use going
 * on when it was said, or else the next. One said with no use in the next
 * PLUGGED_WAIT_S ends then; one whose use is still going on (the plug stopped
 * for at most `gapS` before `until`) stays as it is. Labels of plugs not in
 * `seen` are left as they are.
 */
export function closePlugged(
  labels: readonly PlugLabel[],
  seen: readonly PlugUsesSeen[],
): PlugLabel[] {
  return labels.map((label) => {
    if (label.kind !== 'plugged') return label;
    const plug = seen.find((item) => item.deviceId === label.deviceId);
    if (!plug) return label;
    const until = label.end ?? Infinity;
    const use = plug.uses.find((item) => item.end > label.start && item.start < until);
    const expires = label.start + PLUGGED_WAIT_S;
    let end: number | null;
    if (!use || use.start >= expires) {
      end = plug.until >= expires || use ? expires : label.end;
    } else if (plug.until - use.end <= plug.gapS) {
      end = label.end;
    } else {
      end = use.end;
    }
    if (end !== null && label.end !== null) end = Math.min(end, label.end);
    return end === label.end ? label : { ...label, end };
  });
}
