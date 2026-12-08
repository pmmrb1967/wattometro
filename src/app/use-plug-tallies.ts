// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What the plugs and circuits said of each named appliance over the days the
 * summary counted (src/nilm/plug-check.ts, tallyByLabel): their traces for
 * those days (plug-traces.ts) against the days' cycles, as named there.
 */
import { useEffect, useState } from 'react';
import { classify, type Appliance } from '../nilm/appliances';
import type { DayAnalysis } from '../nilm/day';
import { checkDay, tallyByLabel, type PlugTally } from '../nilm/plug-check';
import type { HouseholdEnergy } from './household-energy';
import { loadPlugTraces, plugMeters } from './plug-traces';

/** By labelKey; empty without plugs or while loading. */
export function usePlugTallies(
  householdId: string,
  energy: HouseholdEnergy,
  analyses: readonly DayAnalysis[],
  appliances: readonly Appliance[] | null,
): ReadonlyMap<string, PlugTally> {
  const [tallies, setTallies] = useState<{
    analyses: readonly DayAnalysis[];
    tallies: Map<string, PlugTally>;
  } | null>(null);
  const devices = energy.devices;
  const plugKey = plugMeters(energy.meters, devices).join(',');

  useEffect(() => {
    if (plugKey === '' || analyses.length === 0 || !appliances) return;
    let current = true;
    void (async () => {
      const days = [];
      for (const analysis of analyses) {
        const traces = await loadPlugTraces(householdId, plugKey.split(','), devices, analysis.day);
        if (traces.length === 0) continue;
        days.push({
          cycles: analysis.cycles,
          names: classify(analysis.cycles, appliances),
          byCycle: checkDay(analysis.cycles, traces).byCycle,
        });
      }
      if (current) setTallies({ analyses, tallies: tallyByLabel(days) });
    })();
    return () => {
      current = false;
    };
  }, [householdId, plugKey, devices, analyses, appliances]);

  return tallies?.analyses === analyses ? tallies.tallies : NONE;
}

const NONE: ReadonlyMap<string, PlugTally> = new Map();
