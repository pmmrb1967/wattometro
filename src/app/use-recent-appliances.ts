// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useState } from 'react';
import { lisbonToday } from '../lib/time';
import type { DayAnalysis } from '../nilm/day';
import type { RecentAppliances as Recent } from '../nilm/recent';
import { useAppliances } from './appliances-store';
import type { HouseholdEnergy } from './household-energy';
import type { PlugTally } from '../nilm/plug-check';
import { plugMeters } from './plug-traces';
import { loadRecentDays } from './recent-appliances';
import { useSession } from './session';

const NO_ANALYSES: DayAnalysis[] = [];
const NO_TALLIES: ReadonlyMap<string, PlugTally> = new Map();

type Loaded = {
  key: string;
  recent: Recent | null;
  analyses: DayAnalysis[];
  tallies: ReadonlyMap<string, PlugTally>;
};

/**
 * The last days' named appliances (also for "Tarifários"): `active` false
 * without a Shelly on the board or named appliances; `recent` undefined while
 * it works, null when it failed.
 */
export function useRecentAppliances(energy: HouseholdEnergy): {
  active: boolean;
  recent: Recent | null | undefined;
  /** The counted days' analyses, once `recent` is there. */
  analyses: DayAnalysis[];
  /** What the plugs said of each appliance, by labelKey (src/nilm/plug-check.ts). */
  tallies: ReadonlyMap<string, PlugTally>;
} {
  const { me } = useSession();
  const meter = energy.houseShelly;
  const [today] = useState(lisbonToday);
  const known = useAppliances(me.householdId);
  const appliances = known.kind === 'ready' ? known.appliances : null;
  const tariffs = energy.tariffs;
  const waiting = tariffs === null && !energy.tariffsFailed;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const devices = energy.devices;
  const plugs = plugMeters(energy.meters, devices);
  const plugKey = plugs.join(',');
  const plugged = devices.map((device) => [device.id, device.applianceLabels]);
  const key = JSON.stringify([
    meter,
    today,
    energy.shellyFrom,
    tariffs,
    appliances,
    plugKey,
    plugged,
  ]);

  useEffect(() => {
    if (!meter || !appliances || appliances.length === 0 || waiting) return;
    let current = true;
    void loadRecentDays({
      householdId: me.householdId,
      meter,
      today,
      shellyFrom: energy.shellyFrom,
      tariffs,
      appliances,
      plugs: plugKey === '' ? [] : plugKey.split(','),
      devices,
    }).then((loaded) => {
      if (current)
        setLoaded({
          key,
          recent: loaded?.recent ?? null,
          analyses: loaded?.analyses ?? [],
          tallies: loaded?.tallies ?? NO_TALLIES,
        });
    });
    return () => {
      current = false;
    };
  }, [
    key,
    me.householdId,
    meter,
    today,
    energy.shellyFrom,
    tariffs,
    appliances,
    waiting,
    plugKey,
    devices,
  ]);

  const active = Boolean(meter && appliances && appliances.length > 0);
  const ready = active && loaded?.key === key;
  return {
    active,
    recent: ready ? loaded.recent : undefined,
    analyses: ready ? loaded.analyses : NO_ANALYSES,
    tallies: ready ? loaded.tallies : NO_TALLIES,
  };
}
