// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The cards at the top of "Consumo": the month's bill, the baseload, the last
 * 12 months and the unusual days, each a link to its section below. The
 * figures come from the page (Consumption.tsx), worked out once for both.
 */
import { useMemo } from 'react';
import { yearTotals } from '../domain/consumption';
import { SummaryCard, SummaryCards } from '../components/SummaryCards';
import { t } from '../i18n/pt-PT';
import { formatCents, formatWholeEuros } from '../lib/money';
import { formatKwh, formatPower } from '../lib/units';
import { RECENT_ANOMALY_DAYS, type Anomaly } from '../ml/anomalies';
import { dayLabel } from './use-anomalies';
import { monthName, type ForecastResult } from './use-bill-forecast';

const texts = t.consumption.summary;

export interface BaseloadSummary {
  recent: { watts: number; nights: number } | null;
  cost: { annualWh: number; annualCents: number } | null;
}

function ForecastCard({ result }: { result: ForecastResult | null | undefined }) {
  if (result === undefined) {
    return (
      <SummaryCard
        icon="bill"
        label={texts.forecastTitle}
        value={texts.loading}
        to="/consumo#previsao"
      />
    );
  }
  if (result === null) {
    return (
      <SummaryCard
        icon="bill"
        label={texts.forecastTitle}
        value={texts.forecastNotEnough}
        to="/consumo#previsao"
      />
    );
  }
  const { forecast } = result;
  const money = forecast.costCents !== null;
  return (
    <SummaryCard
      icon="bill"
      label={`${texts.forecastTitle} · ${monthName(forecast.month)}`}
      value={money ? formatWholeEuros(forecast.costCents ?? 0) : formatKwh(forecast.totalWh, 0)}
      detail={texts.forecastSpent(
        money ? formatCents(forecast.spentCents ?? 0) : formatKwh(forecast.knownWh, 0),
        forecast.knownDays,
      )}
      to="/consumo#previsao"
    />
  );
}

export function ConsumptionSummary({
  forecast,
  baseload,
  quarters,
  anomalies,
}: {
  forecast: ForecastResult | null | undefined;
  baseload: BaseloadSummary;
  quarters: readonly { energyWh: number }[];
  anomalies: Anomaly[] | undefined;
}) {
  const year = useMemo(() => yearTotals(quarters), [quarters]);
  const { recent, cost } = baseload;
  const latest = anomalies?.[0];
  return (
    <SummaryCards label={texts.label}>
      <ForecastCard result={forecast} />
      <SummaryCard
        icon="night"
        label={t.consumption.baseload.title}
        value={recent ? formatPower(recent.watts) : texts.baseloadNone}
        detail={
          cost
            ? texts.baseloadYear(formatWholeEuros(cost.annualCents))
            : recent
              ? texts.baseloadNights(recent.nights)
              : null
        }
        to="/consumo#consumo-base"
      />
      <SummaryCard
        icon="chart"
        label={texts.yearTitle}
        value={formatKwh(year.totalWh, 0)}
        detail={
          // Fewer days than a year (a few missing ones aside): the total is not a year's.
          year.days < 360
            ? texts.fewDays(year.days, formatKwh(year.perDayWh))
            : texts.perDay(formatKwh(year.perDayWh))
        }
        to="/consumo#consumo-grafico"
      />
      <SummaryCard
        icon="unusual"
        label={texts.unusualTitle}
        value={
          anomalies === undefined
            ? texts.loading
            : anomalies.length === 0
              ? texts.unusualNone
              : texts.unusualCount(anomalies.length)
        }
        detail={
          latest
            ? texts.unusualLatest(dayLabel(latest.date))
            : anomalies
              ? texts.unusualNoneHint(RECENT_ANOMALY_DAYS)
              : null
        }
        tone={latest ? 'attention' : 'neutral'}
        to="/consumo#fora-do-habitual"
      />
    </SummaryCards>
  );
}
