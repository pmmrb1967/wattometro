// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useState } from 'react';
import { lisbonToday } from '../lib/time';
import type { DayAnalysis } from '../nilm/day';
import type { RecentAppliances as Recent } from '../nilm/recent';
import { useAppliances } from './appliances-store';
import type { HouseholdEnergy } from './household-energy';
import { loadRecentDays } from './recent-appliances';
import { useSession } from './session';

const NO_ANALYSES: DayAnalysis[] = [];

type Loaded = { key: string; recent: Recent | null; analyses: DayAnalysis[] };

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
} {
  const { me } = useSession();
  const meter = energy.houseShelly;
  const [today] = useState(lisbonToday);
  const known = useAppliances(me.householdId);
  const appliances = known.kind === 'ready' ? known.appliances : null;
  const tariffs = energy.tariffs;
  const waiting = tariffs === null && !energy.tariffsFailed;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = JSON.stringify([meter, today, energy.shellyFrom, tariffs, appliances]);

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
    }).then((loaded) => {
      if (current)
        setLoaded({ key, recent: loaded?.recent ?? null, analyses: loaded?.analyses ?? [] });
    });
    return () => {
      current = false;
    };
  }, [key, me.householdId, meter, today, energy.shellyFrom, tariffs, appliances, waiting]);

  const active = Boolean(meter && appliances && appliances.length > 0);
  const ready = active && loaded?.key === key;
  return {
    active,
    recent: ready ? loaded.recent : undefined,
    analyses: ready ? loaded.analyses : NO_ANALYSES,
  };
}
