// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The recent unusual days (src/ml/anomalies.ts), for "Agora" and for
 * "Consumo", where the summary card and the list share them.
 */
import { useMemo, useState } from 'react';
import { lisbonToday, type LocalDate } from '../lib/time';
import { recentAnomalies, type Anomaly } from '../ml/anomalies';
import type { HouseholdEnergy } from './household-energy';
import { useWeather } from './use-weather';

/** The unusual days of the last RECENT_ANOMALY_DAYS, newest first; undefined while loading. */
export function useAnomalies(energy: HouseholdEnergy): Anomaly[] | undefined {
  const [today] = useState(lisbonToday);
  const weather = useWeather(today);
  const { quarters, tariff } = energy;
  return useMemo(() => {
    if (!quarters || !weather || tariff === undefined) return undefined;
    return recentAnomalies(quarters, tariff, weather.daily, today);
  }, [quarters, tariff, weather, today]);
}

const DAY = new Intl.DateTimeFormat('pt-PT', {
  weekday: 'long',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
/** E.g. "segunda-feira, 14/dez.". */
export const dayLabel = (date: LocalDate) => DAY.format(new Date(`${date}T12:00:00Z`));
