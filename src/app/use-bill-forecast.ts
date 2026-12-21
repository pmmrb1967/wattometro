// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The month's bill before it arrives (src/ml/bill-forecast.ts), for the card of
 * "Agora" and for "Consumo", where the summary card and the section share it.
 */
import { useMemo, useState } from 'react';
import { lisbonToday } from '../lib/time';
import type { ChosenForecast } from '../ml/bill-forecast';
import { currentMonthForecast } from '../ml/month-forecast';
import type { HouseholdEnergy } from './household-energy';
import { useWeather, type Weather } from './use-weather';

export interface ForecastResult extends ChosenForecast {
  weather: Weather;
}

/** The forecast of the current month; undefined while loading, null without enough data. */
export function useBillForecast(energy: HouseholdEnergy): ForecastResult | null | undefined {
  const [today] = useState(lisbonToday);
  const weather = useWeather(today);
  const { quarters, tariffs, tariffsFailed } = energy;
  return useMemo(() => {
    if (!quarters || !weather || (tariffs === null && !tariffsFailed)) return undefined;
    const chosen = currentMonthForecast(quarters, tariffs, weather.daily, today);
    return chosen ? { ...chosen, weather } : null;
  }, [quarters, tariffs, tariffsFailed, weather, today]);
}

const MONTH_NAME = new Intl.DateTimeFormat('pt-PT', { month: 'long', timeZone: 'UTC' });
/** E.g. "dezembro". */
export const monthName = (month: string) => MONTH_NAME.format(new Date(`${month}-15T12:00:00Z`));
