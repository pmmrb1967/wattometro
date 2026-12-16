// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * A plug for several appliances knows them again (docs/shelly.md, "O que está
 * ligado", asked by the user on 2026-12-16): a use that looks like one the
 * user named on that plug before takes that name, shown as recognised; one
 * that looks like none is asked about ("O que era?"). Only the plug's own
 * view counts (signatureOfUse): its median power, its 90th percentile and the
 * rhythm of its pulses. A recognised name is never kept nor taught to the
 * house's appliances (plug-lessons.ts): only what the user said is.
 */
import type { PlugSignature } from '../domain/plug-labels';
import { labelKey } from './plug-check';

/** A use the user named, with how it looked. */
export interface KnownUse {
  deviceId: string;
  label: string;
  signature: PlugSignature;
}

/**
 * How far apart two looks may be, as a share of the larger: the same
 * appliance on the same plug repeats within a few per cent (the voltage moves
 * a resistance's power by ~5 %); the power spreads more with what it heats.
 */
const POWER_TOLERANCE = 0.2;
const PEAK_TOLERANCE = 0.25;
const PERIOD_TOLERANCE = 0.3;

const apart = (a: number, b: number, tolerance: number) =>
  Math.abs(a - b) / (tolerance * Math.max(a, b, 1));

/** 0 for the same look; above 1, another appliance. */
export function signatureDistance(a: PlugSignature, b: PlugSignature): number {
  let distance = Math.max(
    apart(a.powerW, b.powerW, POWER_TOLERANCE),
    apart(a.peakW, b.peakW, PEAK_TOLERANCE),
  );
  if (a.periodS !== null && b.periodS !== null) {
    distance = Math.max(distance, apart(a.periodS, b.periodS, PERIOD_TOLERANCE));
  }
  return distance;
}

export interface Recognised {
  /** The name of the closest use the user named. */
  label: string;
  /** Other names whose uses look alike as well ("pode ser também…"). */
  alsoFits: string[];
}

/** What `signature` looks like among the uses named on that plug; null: none alike. */
export function recogniseUse(
  deviceId: string,
  signature: PlugSignature,
  known: readonly KnownUse[],
): Recognised | null {
  const best = new Map<string, { label: string; distance: number }>();
  for (const use of known) {
    if (use.deviceId !== deviceId) continue;
    const distance = signatureDistance(signature, use.signature);
    if (distance > 1) continue;
    const key = labelKey(use.label);
    const kept = best.get(key);
    // The latest name given wins among the spellings of one name.
    if (!kept || distance <= kept.distance) best.set(key, { label: use.label, distance });
  }
  const ranked = [...best.values()].sort((a, b) => a.distance - b.distance);
  const [first, ...others] = ranked;
  return first ? { label: first.label, alsoFits: others.map((item) => item.label) } : null;
}
