// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * "Potência": the lowest contracted power that would not have tripped in the
 * last year (per second for 90 days, the retention; minute peaks before), the
 * month by month peaks with E-Redes as a warning, the saving on the fixed term, the
 * times the meter started counting towards a cut at the current contract, and
 * the moments closest to the limit. Calculation: src/domain/contracted-power.ts.
 */
import { CardTitle } from '../components/CardTitle';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  annualFixedCents,
  DEFAULT_MARGIN_PCT,
  periodPeak,
  decodePeaks,
  nearTripEpisodes,
  offerFixedPerDay,
  samplesOf,
  recommendTier,
  SINGLE_PHASE,
  tripSeconds,
  tripThreshold,
  type NearTripEpisode,
  type Recommendation,
  type TierEvaluation,
} from '../domain/contracted-power';
import { addMonths } from '../domain/consumption';
import type { Offer } from '../domain/erse';
import {
  monthPeaks,
  seasonWarning,
  type MonthPeaks,
  type SeasonWarning,
} from '../domain/power-year';
import { tariffOn, type Tariff } from '../domain/tariff';
import { isHouseMeter } from '../domain/device-role';
import { HowItWorks } from '../components/HowItWorks';
import { SummaryCard, SummaryCards } from '../components/SummaryCards';
import { AddShellyLink } from './AddShellyLink';
import { PageTabs } from './PageTabs';
import { PowerDayChart } from './PowerDayChart';
import { t } from '../i18n/pt-PT';
import { formatCents, microToPtInput, parsePtPrice, type MicroEuros } from '../lib/money';
import { formatLisbonDateTime, lisbonToday } from '../lib/time';
import { formatKva, formatPower } from '../lib/units';
import { InfoTip } from '../components/InfoTip';
import {
  fetchOffers,
  fetchPeakRecords,
  fetchPower,
  fetchTariffs,
  type Power as PowerData,
} from './api';
import { useHouseholdEnergy } from './household-energy';
import { useSession } from './session';

const texts = t.power;
/** The recommendation and the month by month peaks. */
const PERIOD_DAYS = 365;
/** "Perto do corte": only where there are per-second values. */
const NEAR_TRIP_DAYS = 90;
const MONTH_NAME = new Intl.DateTimeFormat('pt-PT', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const monthName = (month: string) => MONTH_NAME.format(new Date(`${month}-15T12:00:00Z`));
const DAY = 86_400;
const VAT_POWER_LIMIT_VA = 6900;
/** Episodes shown: those that reached at least this share of the time to trip. */
const SHOWN_PROGRESS_PCT = 50;

type MeterData = PowerData['meters'][number];

/** Multiples of the contracted power shown in "Quando o contador corta". */
const RULE_RATIOS = [1.2, 1.5, 2, 3];
const RATIO = new Intl.NumberFormat('pt-PT', { maximumFractionDigits: 1 });
/** Without a tariff, the most common contract as the example. */
const EXAMPLE_VA = 6900;

/** The trip rule itself, with the household's contract (or an example). */
function TripRuleSection({ contractVa }: { contractVa: number | null }) {
  const rule = texts.tripRule;
  const va = contractVa ?? EXAMPLE_VA;
  return (
    <section className="card">
      <h2>{rule.title}</h2>
      <p className="lead">{rule.intro(RATIO.format(SINGLE_PHASE.k), String(SINGLE_PHASE.q))}</p>
      <p>{contractVa === null ? rule.example(formatKva(va)) : rule.forContract(formatKva(va))}</p>
      <table className="table">
        <thead>
          <tr>
            <th>{rule.columns.power}</th>
            <th>{rule.columns.time}</th>
          </tr>
        </thead>
        <tbody>
          {RULE_RATIOS.map((ratio) => {
            const demand = Math.round(va * ratio);
            const seconds = tripSeconds(demand, va, SINGLE_PHASE);
            return (
              <tr key={ratio}>
                <td>
                  {ratio === SINGLE_PHASE.k ? '≤ ' : ''}
                  {rule.times(formatKva(demand), RATIO.format(ratio))}
                </td>
                <td>
                  {seconds === null ? rule.never : texts.nearTrip.duration(Math.round(seconds))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="hint">{rule.threePhase}</p>
      <p className="hint">{rule.source}</p>
    </section>
  );
}

/** The highest quarter hours shown: the first few say it (the rest are alike). */
const TOP_SHOWN = 5;

function meterName(meter: string, devices: PowerData['devices']): string {
  const [deviceId, channel] = meter.split(':');
  const name = devices.find((device) => device.id === deviceId)?.name ?? deviceId ?? meter;
  return channel && channel !== '0' ? `${name} · ${t.now.channel(Number(channel))}` : name;
}

const peakOf = (meter: MeterData) => periodPeak(meter);

function tierResult(evaluation: TierEvaluation): string {
  const simulation = evaluation.simulation;
  switch (evaluation.status) {
    case 'clear':
      return texts.clear;
    case 'unknown':
      return texts.unknown;
    case 'safe':
      return simulation?.closest
        ? texts.safe(simulation.closest.progressPct, formatLisbonDateTime(simulation.closest.ts))
        : texts.clear;
    case 'trips': {
      const first = simulation?.trips[0];
      return first
        ? texts.trips(simulation.trips.length, formatLisbonDateTime(first.ts), formatKva(first.va))
        : texts.unknown;
    }
  }
}

/** The ERSE offers, for the fixed term at other tiers: null while loading, 'none' without them. */
function useOffers(): Offer[] | null | 'none' {
  const [offers, setOffers] = useState<Offer[] | null | 'none'>(null);
  useEffect(() => {
    let active = true;
    void fetchOffers().then((file) => {
      if (active) setOffers(file ? file.offers : 'none');
    });
    return () => {
      active = false;
    };
  }, []);
  return offers;
}

/** What a tier costs more (positive) or saves (negative) a year, by the ERSE price; null without one. */
function tierDifference(offers: Offer[] | null | 'none', tariff: Tariff, tierVa: number) {
  if (tierVa === tariff.powerVa) return 0;
  if (offers === null || offers === 'none') return null;
  const match = offerFixedPerDay(offers, tariff, tierVa);
  if (!match) return null;
  return (
    annualFixedCents(tariff, tierVa, match.fixedPerDay) -
    annualFixedCents(tariff, tariff.powerVa, tariff.fixedPerDay)
  );
}

function TierPerYear({
  offers,
  tariff,
  tierVa,
}: {
  offers: Offer[] | null | 'none';
  tariff: Tariff;
  tierVa: number;
}) {
  if (tierVa === tariff.powerVa) return <>{texts.tierCurrent}</>;
  const difference = tierDifference(offers, tariff, tierVa);
  if (difference === null) return <>{texts.tierNoPrice}</>;
  return difference <= 0 ? (
    <span className="success">{texts.tierSaves(formatCents(-difference))}</span>
  ) : (
    <>{texts.tierCosts(formatCents(difference))}</>
  );
}

/** ERSE's steps to change the contracted power (docs/contracted-power.md). */
function ChangeSteps() {
  const change = texts.change;
  return (
    <section className="card" id="mudar">
      <h2>{change.title}</h2>
      <ol className="steps">
        {change.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="hint">{change.source}</p>
    </section>
  );
}

/** The verdict and its reason behind an (i); what it is worth a year is on the summary card. */
function VerdictRow({
  verdict,
  why,
  error = false,
}: {
  verdict: string;
  why: string;
  error?: boolean;
}) {
  return (
    <div className="verdict-row">
      <p className={error ? 'verdict has-info error' : 'verdict has-info'}>
        {verdict}
        <InfoTip text={why} inline />
      </p>
    </div>
  );
}

/**
 * What lowering to `targetVa` saves a year on the fixed term: with the price
 * typed, or else the ERSE offer's with the same fixed term as the contract.
 * `loading` while the offers come.
 */
function savingOf(
  tariff: Tariff,
  targetVa: number,
  offers: Offer[] | null | 'none',
  typed: string,
): {
  loading: boolean;
  match: ReturnType<typeof offerFixedPerDay>;
  typedPrice: MicroEuros | null;
  cents: number | null;
} {
  if (offers === null) return { loading: true, match: null, typedPrice: null, cents: null };
  const match = offers === 'none' ? null : offerFixedPerDay(offers, tariff, targetVa);
  const typedPrice: MicroEuros | null = typed.trim() === '' ? null : parsePtPrice(typed);
  const price = typedPrice ?? match?.fixedPerDay ?? null;
  const cents =
    price === null
      ? null
      : annualFixedCents(tariff, tariff.powerVa, tariff.fixedPerDay) -
        annualFixedCents(tariff, targetVa, price);
  return { loading: false, match, typedPrice, cents };
}

function Saving({
  tariff,
  targetVa,
  offers,
  typed,
  onType,
}: {
  tariff: Tariff;
  targetVa: number;
  offers: Offer[] | null | 'none';
  typed: string;
  onType: (typed: string) => void;
}) {
  const verdict = texts.verdictLower(formatKva(tariff.powerVa), formatKva(targetVa));
  const { loading, match, typedPrice, cents } = savingOf(tariff, targetVa, offers, typed);
  if (loading) {
    return <VerdictRow verdict={verdict} why={texts.verdictLowerWhy} />;
  }
  return (
    <div className="form">
      <VerdictRow verdict={verdict} why={texts.verdictLowerWhy} />
      {tariff.powerVa > VAT_POWER_LIMIT_VA && targetVa <= VAT_POWER_LIMIT_VA && (
        <p className="hint">{texts.vatNote}</p>
      )}
      {/* Without a price from the ERSE offers, the field is the only way to a saving: open. */}
      <details className="adjust" open={!match}>
        <summary>{texts.otherPrice}</summary>
        {match && typedPrice === null && (
          <p className="hint">{texts.priceFrom(match.offer.name, match.offer.supplier)}</p>
        )}
        {!match && <p className="hint">{texts.priceMissing}</p>}
        <label>
          {texts.priceLabel(formatKva(targetVa))}
          <input
            inputMode="decimal"
            autoComplete="off"
            value={typed}
            placeholder={match ? microToPtInput(match.fixedPerDay) : '0,0000'}
            onChange={(event) => onType(event.target.value)}
          />
        </label>
        {/* The answer next to the field typed in (the summary card follows it too). */}
        {typedPrice !== null && cents !== null && (
          <p className="success">{texts.typedSaving(formatCents(cents))}</p>
        )}
      </details>
    </div>
  );
}

/** The recommended tier, worked out once for the summary card and the section. */
interface RecommendationState {
  recommendation: Recommendation | null;
  failed: boolean;
}

function useRecommendation(
  meter: MeterData | undefined,
  from: number,
  to: number,
  margin: number,
  enabled: boolean,
): RecommendationState {
  const { signOut } = useSession();
  const [result, setResult] = useState<{ key: string; recommendation: Recommendation } | null>(
    null,
  );
  const [failed, setFailed] = useState(false);
  const key = meter ? `${meter.meter}:${margin}:${from}` : '';

  useEffect(() => {
    if (!meter || !enabled) return;
    let active = true;
    void recommendTier({
      peak: peakOf(meter),
      marginPct: margin,
      curve: SINGLE_PHASE,
      fetchPeaks: async (threshold) => {
        const outcome = await fetchPeakRecords(meter.meter, from, to, threshold);
        if (!outcome.ok) {
          if (outcome.reason === 'unauthenticated') signOut();
          throw new Error(outcome.reason);
        }
        return { minutes: decodePeaks(outcome.records), truncated: outcome.truncated };
      },
    }).then(
      (recommendation) => {
        if (active) setResult({ key, recommendation });
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [key, meter, margin, from, to, enabled, signOut]);

  return { recommendation: result?.key === key ? result.recommendation : null, failed };
}

function RecommendationSection({
  tariff,
  season,
  state,
  offers,
  margin,
  onMargin,
  typed,
  onType,
}: {
  season: SeasonWarning | null;
  tariff: Tariff | null;
  state: RecommendationState;
  offers: Offer[] | null | 'none';
  margin: number;
  onMargin: (margin: number) => void;
  typed: string;
  onType: (typed: string) => void;
}) {
  const { recommendation, failed } = state;
  const recommendedVa = recommendation?.recommendedVa ?? null;
  const estimated =
    recommendation?.evaluations.reduce((sum, e) => sum + e.estimatedMinutes, 0) ?? 0;

  return (
    <section className="card" id="recomendacao">
      <h2>{texts.recommended}</h2>
      {!tariff && (
        <p className="hint">
          <Link to="/definicoes#tarifario">{texts.noTariff}</Link>
        </p>
      )}

      {failed && <p className="error">{t.errors.unavailable}</p>}
      {!failed && recommendation === null && <p className="hint">{texts.computing}</p>}
      {recommendation && (
        <>
          {recommendedVa === null ? (
            <p className="error">{texts.tooHigh}</p>
          ) : !tariff ? null : recommendedVa < tariff.powerVa ? (
            <Saving
              tariff={tariff}
              targetVa={recommendedVa}
              offers={offers}
              typed={typed}
              onType={onType}
            />
          ) : recommendedVa === tariff.powerVa ? (
            <VerdictRow
              verdict={texts.verdictSame(formatKva(tariff.powerVa))}
              why={texts.verdictSameWhy}
            />
          ) : (
            <VerdictRow
              verdict={texts.verdictHigher(formatKva(tariff.powerVa), formatKva(recommendedVa))}
              why={texts.verdictHigherWhy(formatKva(tariff.powerVa))}
              error
            />
          )}

          {season && recommendedVa !== null && (!tariff || recommendedVa <= tariff.powerVa) && (
            <p className="error">
              {texts.season(
                monthName(season.month),
                formatPower(season.eredesW),
                Math.round(((season.eredesW - season.measuredW) * 100) / season.measuredW),
                formatPower(season.measuredW),
              )}
            </p>
          )}
          {recommendation.evaluations.length > 0 && (
            <>
              <h3>{texts.tiersTitle}</h3>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{texts.tierColumns.tier}</th>
                      {tariff && <th>{texts.tierColumns.perYear}</th>}
                      <th>{texts.tierColumns.result}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recommendation.evaluations.map((evaluation) => (
                      <tr key={evaluation.tierVa}>
                        <td>{formatKva(evaluation.tierVa)}</td>
                        {tariff && (
                          <td>
                            <TierPerYear
                              offers={offers}
                              tariff={tariff}
                              tierVa={evaluation.tierVa}
                            />
                          </td>
                        )}
                        <td className={evaluation.status === 'trips' ? 'error' : undefined}>
                          {tierResult(evaluation)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {tariff && recommendation.evaluations.length > 1 && (
            <p className="hint">{texts.perYearHint}</p>
          )}
          {estimated > 0 && <p className="hint">{texts.estimated(estimated)}</p>}
          {tariff && recommendedVa !== null && recommendedVa !== tariff.powerVa && (
            <p>
              <Link to="/potencia/corte#mudar">{texts.changeLink}</Link>
            </p>
          )}
        </>
      )}
      <details className="adjust form">
        <summary>{texts.adjustMargin(margin)}</summary>
        <label>
          {texts.margin}
          <input
            type="number"
            min={0}
            max={50}
            value={margin}
            onChange={(event) =>
              onMargin(Math.min(50, Math.max(0, Math.floor(Number(event.target.value)) || 0)))
            }
          />
          <span className="hint">{texts.marginHint}</span>
        </label>
      </details>
    </section>
  );
}

type NearTripState =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'truncated' }
  | { kind: 'done'; episodes: NearTripEpisode[]; estimatedMinutes: number };

/** Since `from`, the times the meter started counting towards a cut at the contract. */
function useNearTrip(
  meter: MeterData | undefined,
  from: number,
  to: number,
  contractVa: number | null,
  enabled: boolean,
): NearTripState {
  const { signOut } = useSession();
  const threshold = contractVa === null ? null : tripThreshold(contractVa, 0, SINGLE_PHASE);
  const key = meter && contractVa !== null ? `${meter.meter}:${contractVa}:${from}` : '';
  const [result, setResult] = useState<{ key: string; state: NearTripState } | null>(null);

  useEffect(() => {
    if (!meter || contractVa === null || threshold === null || !enabled) return;
    let active = true;
    const done = (state: NearTripState) => {
      if (active) setResult({ key, state });
    };
    // Below the threshold all along: nothing to fetch.
    if (peakOf(meter) <= threshold) {
      done({ kind: 'done', episodes: [], estimatedMinutes: 0 });
      return;
    }
    void fetchPeakRecords(meter.meter, from, to, threshold).then((outcome) => {
      if (!outcome.ok) {
        if (outcome.reason === 'unauthenticated') signOut();
        done({ kind: 'failed' });
        return;
      }
      if (outcome.truncated) {
        done({ kind: 'truncated' });
        return;
      }
      const { samples, estimatedMinutes } = samplesOf(decodePeaks(outcome.records));
      done({
        kind: 'done',
        episodes: nearTripEpisodes(samples, contractVa, SINGLE_PHASE),
        estimatedMinutes,
      });
    });
    return () => {
      active = false;
    };
  }, [key, meter, from, to, threshold, contractVa, enabled, signOut]);

  return result?.key === key ? result.state : { kind: 'loading' };
}

/** The episodes worth listing (newest first) and the closest to a cut. */
function nearTripParts(state: NearTripState): {
  shown: NearTripEpisode[];
  closest: NearTripEpisode | null;
} {
  if (state.kind !== 'done') return { shown: [], closest: null };
  return {
    shown: state.episodes
      .filter((episode) => episode.tripped || episode.progressPct >= SHOWN_PROGRESS_PCT)
      .sort((a, b) => b.start - a.start),
    closest:
      state.episodes.length > 0
        ? state.episodes.reduce((best, episode) =>
            episode.progressPct > best.progressPct ? episode : best,
          )
        : null,
  };
}

function NearTripSection({ state, contractVa }: { state: NearTripState; contractVa: number }) {
  const nearTexts = texts.nearTrip;
  const threshold = tripThreshold(contractVa, 0, SINGLE_PHASE);
  const { shown, closest } = nearTripParts(state);
  const columns = nearTexts.columns;

  return (
    <section className="card" id="perto-do-corte">
      <CardTitle
        title={nearTexts.title}
        info={nearTexts.intro(formatKva(threshold), formatKva(contractVa))}
      />
      {state.kind === 'loading' && <p className="hint">{nearTexts.computing}</p>}
      {state.kind === 'failed' && <p className="error">{t.errors.unavailable}</p>}
      {state.kind === 'truncated' && <p className="error">{nearTexts.tooMany}</p>}
      {state.kind === 'done' && state.episodes.length === 0 && (
        <p className="success">{nearTexts.none}</p>
      )}
      {state.kind === 'done' && shown.length === 0 && closest && (
        <p className="success">
          {nearTexts.closest(
            state.episodes.length,
            closest.progressPct,
            formatLisbonDateTime(closest.start),
          )}
        </p>
      )}
      {shown.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{columns.when}</th>
                <th>{columns.duration}</th>
                <th>{columns.peak}</th>
                <th>{columns.progress}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((episode) => (
                <tr key={episode.start}>
                  <td>{formatLisbonDateTime(episode.start)}</td>
                  <td>{nearTexts.duration(episode.seconds)}</td>
                  <td>{formatKva(episode.peakVa)}</td>
                  <td>{episode.tripped ? nearTexts.tripped : `${episode.progressPct} %`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {state.kind === 'done' && state.estimatedMinutes > 0 && (
        <p className="hint">{texts.estimated(state.estimatedMinutes)}</p>
      )}
    </section>
  );
}

/** "O último ano": the highest peak of each month, from the Shelly or (lower bound) E-Redes. */
function YearSection({ rows, tariff }: { rows: readonly MonthPeaks[]; tariff: Tariff | null }) {
  const year = texts.year;
  const shown = rows.filter((row) => row.shelly !== null || row.eredesW !== null);
  if (shown.length === 0) return null;
  const withShelly = shown.some((row) => row.shelly !== null);
  const withEredes = shown.some((row) => row.eredesW !== null);
  return (
    <section className="card">
      <CardTitle title={year.title} info={year.intro} />
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{year.columns.month}</th>
              {withShelly && <th>{year.columns.shelly}</th>}
              {withEredes && <th>{year.columns.eredes}</th>}
            </tr>
          </thead>
          <tbody>
            {[...shown].reverse().map((row) => (
              <tr key={row.month}>
                <td>{monthName(row.month)}</td>
                {withShelly && (
                  <td>
                    {row.shelly === null
                      ? year.none
                      : `${formatKva(row.shelly.peak)}${row.shelly.estimated ? year.estimatedMark : ''}`}
                  </td>
                )}
                {withEredes && (
                  <td>{row.eredesW === null ? year.none : formatPower(row.eredesW)}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.some((row) => row.shelly?.estimated) && <p className="hint">{year.estimated}</p>}
      {tariff && (
        <p className="hint">
          {year.limit(
            formatKva(tariff.powerVa),
            formatKva(tripThreshold(tariff.powerVa, 0, SINGLE_PHASE)),
          )}
        </p>
      )}
    </section>
  );
}

function TopSection({ meter, tariff }: { meter: MeterData; tariff: Tariff | null }) {
  const columns = texts.topColumns;
  return (
    <section className="card">
      <h2>{texts.topTitle}</h2>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{columns.when}</th>
              <th>{columns.peak}</th>
              {tariff && <th>{columns.share}</th>}
            </tr>
          </thead>
          <tbody>
            {meter.top.slice(0, TOP_SHOWN).map((quarter) => (
              <tr key={quarter.ts}>
                <td>{formatLisbonDateTime(quarter.ts)}</td>
                <td>
                  {quarter.estimated
                    ? `${formatPower(quarter.peak)} ${texts.topEstimatedMark}`
                    : formatKva(quarter.peak)}
                </td>
                {tariff && <td>{Math.round((quarter.peak * 100) / tariff.powerVa)} %</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {meter.top.some((quarter) => quarter.estimated) && (
        <p className="hint">{texts.topEstimated}</p>
      )}
    </section>
  );
}

/**
 * The cards at the top of "Recomendação": the tier to have and what it saves,
 * the contract and where the meter starts counting, the highest peak and the
 * times close to a cut, each a link to the detail.
 */
function PowerSummary({
  meter,
  tariff,
  state,
  saving,
  nearTrip,
}: {
  meter: MeterData;
  tariff: Tariff | null;
  state: RecommendationState;
  saving: number | null;
  nearTrip: NearTripState;
}) {
  const summary = texts.summary;
  const recommendedVa = state.recommendation?.recommendedVa;
  const recommendedCard = () => {
    if (state.failed) return { value: summary.unavailable, detail: null, tone: 'neutral' as const };
    if (!state.recommendation)
      return { value: summary.loading, detail: null, tone: 'neutral' as const };
    if (recommendedVa === null || recommendedVa === undefined) {
      return { value: summary.tooHigh, detail: null, tone: 'attention' as const };
    }
    const value = formatKva(recommendedVa);
    if (!tariff) return { value, detail: null, tone: 'neutral' as const };
    if (recommendedVa < tariff.powerVa) {
      return {
        value,
        detail: saving !== null && saving > 0 ? summary.saves(formatCents(saving)) : summary.lower,
        tone: 'saving' as const,
      };
    }
    if (recommendedVa === tariff.powerVa) {
      return { value, detail: summary.same, tone: 'neutral' as const };
    }
    return { value, detail: summary.higher, tone: 'attention' as const };
  };
  const recommended = recommendedCard();
  const { shown, closest } = nearTripParts(nearTrip);
  const tripped = shown.some((episode) => episode.tripped);
  return (
    <SummaryCards label={summary.label}>
      <SummaryCard
        icon="target"
        label={texts.recommended}
        value={recommended.value}
        detail={recommended.detail}
        tone={recommended.tone}
        to="/potencia#recomendacao"
      />
      {tariff ? (
        <SummaryCard
          icon="bolt"
          label={summary.contract}
          value={formatKva(tariff.powerVa)}
          detail={summary.counts(formatKva(tripThreshold(tariff.powerVa, 0, SINGLE_PHASE)))}
          to="/potencia/corte"
        />
      ) : (
        <SummaryCard
          icon="bolt"
          label={summary.contract}
          value={summary.noContract}
          detail={summary.noContractHint}
          to="/definicoes#tarifario"
        />
      )}
      <SummaryCard
        icon="peak"
        label={summary.peak}
        value={meter.apparentMaxVa === null ? summary.none : formatKva(meter.apparentMaxVa)}
        detail={
          meter.activeMaxW === null ? null : summary.peakActive(formatPower(meter.activeMaxW))
        }
        to="/potencia/picos"
      />
      {tariff && (
        <SummaryCard
          icon="unusual"
          label={texts.nearTrip.title}
          value={
            nearTrip.kind === 'loading'
              ? summary.loading
              : nearTrip.kind === 'done'
                ? shown.length === 0
                  ? summary.nearNone
                  : summary.nearCount(shown.length)
                : summary.unavailable
          }
          detail={
            nearTrip.kind !== 'done'
              ? null
              : tripped
                ? summary.nearTripped
                : closest
                  ? summary.nearClosest(closest.progressPct)
                  : summary.nearFar
          }
          tone={shown.length > 0 ? 'attention' : 'neutral'}
          to="/potencia#perto-do-corte"
        />
      )}
    </SummaryCards>
  );
}

/** The page's views: its tabs, each at its own address. */
export type PowerView = 'recommendation' | 'peaks' | 'trip';

function PowerTabs() {
  const tabs = texts.tabs;
  return (
    <PageTabs
      label={tabs.label}
      tabs={[
        { to: '/potencia', label: tabs.recommendation, end: true },
        { to: '/potencia/picos', label: tabs.peaks },
        { to: '/potencia/corte', label: tabs.trip },
      ]}
    />
  );
}

export function Power({ view = 'recommendation' }: { view?: PowerView }) {
  const { signOut } = useSession();
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const from = now - PERIOD_DAYS * DAY;
  const nearFrom = now - NEAR_TRIP_DAYS * DAY;
  const [data, setData] = useState<PowerData | null | 'unavailable'>(null);
  const [tariff, setTariff] = useState<Tariff | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetchPower(from, now).then((outcome) => {
      if (!active) return;
      if (outcome.ok) setData(outcome.power);
      else if (outcome.reason === 'unauthenticated') signOut();
      else setData('unavailable');
    });
    void fetchTariffs().then((outcome) => {
      if (active && outcome.ok) setTariff(tariffOn(outcome.tariffs, lisbonToday()));
    });
    return () => {
      active = false;
    };
  }, [from, now, signOut]);

  const meters = data && data !== 'unavailable' ? data.meters : [];
  // The meter with most data is likely the main one (the whole house).
  const busiest = [...meters].sort((a, b) => b.minutes - a.minutes)[0];
  const meter = meters.find((item) => item.meter === chosen) ?? busiest;

  // E-Redes and the Shelly's quarters, from the cache the "Consumo" pages share.
  const energy = useHouseholdEnergy();
  const eredes = energy.compare?.eredes ?? (energy.meter === 'eredes' ? energy.quarters : null);
  const shellyQuarters = energy.compare?.shelly ?? null;
  const days = data && data !== 'unavailable' ? data.days : null;
  const rows = useMemo(() => {
    if (!days) return null;
    const current = lisbonToday().slice(0, 7);
    const months = Array.from({ length: 12 }, (_, index) => addMonths(current, index - 11));
    return monthPeaks(
      months,
      days.filter((day) => !meter || day.meter === meter.meter),
      eredes ?? [],
      shellyQuarters ?? [],
    );
  }, [days, meter, eredes, shellyQuarters]);
  const season = rows && meter ? seasonWarning(rows) : null;

  // Worked out once for the summary cards and the sections of "Recomendação".
  const recommending = view === 'recommendation';
  const offers = useOffers();
  const [margin, setMargin] = useState(DEFAULT_MARGIN_PCT);
  const [typed, setTyped] = useState('');
  const recommendation = useRecommendation(meter, from, now, margin, recommending);
  const nearTrip = useNearTrip(meter, nearFrom, now, tariff?.powerVa ?? null, recommending);
  const recommendedVa = recommendation.recommendation?.recommendedVa ?? null;
  const saving =
    tariff && recommendedVa !== null && recommendedVa < tariff.powerVa
      ? savingOf(tariff, recommendedVa, offers, typed).cents
      : null;

  const header = (
    <>
      <h1>{texts.title}</h1>
      <PowerTabs />
      {view === 'recommendation' && <p className="lead">{texts.intro}</p>}
    </>
  );

  if (view === 'trip') {
    return (
      <>
        {header}
        <TripRuleSection contractVa={tariff ? tariff.powerVa : null} />
        <ChangeSteps />
      </>
    );
  }

  const ready = data && data !== 'unavailable';
  return (
    <>
      {header}

      {data === null && <p className="hint">{t.loading}</p>}
      {data === 'unavailable' && <p className="error">{t.errors.unavailable}</p>}
      {ready && !meter && view === 'recommendation' && (
        <section className="card">
          {data.eredes.quarters > 0 && data.eredes.maxEnergyWh !== null ? (
            <>
              <p>{texts.eredesOnly(formatPower(data.eredes.maxEnergyWh * 4))}</p>
              <p className="hint">
                {texts.eredesShelly} <AddShellyLink>{t.home.eredes.addShelly}</AddShellyLink>
              </p>
            </>
          ) : (
            <p>{texts.noShelly}</p>
          )}
        </section>
      )}
      {ready && !meter && view === 'peaks' && rows && <YearSection rows={rows} tariff={tariff} />}
      {ready && meter && meters.length > 1 && (
        <section className="card form">
          <label>
            {texts.meter}
            <select value={meter.meter} onChange={(event) => setChosen(event.target.value)}>
              {meters.map((item) => (
                <option key={item.meter} value={item.meter}>
                  {meterName(item.meter, data.devices)}
                </option>
              ))}
            </select>
          </label>
        </section>
      )}
      {ready && meter && view === 'recommendation' && (
        <>
          <PowerSummary
            meter={meter}
            tariff={tariff}
            state={recommendation}
            saving={saving}
            nearTrip={nearTrip}
          />
          <RecommendationSection
            tariff={tariff}
            season={season}
            state={recommendation}
            offers={offers}
            margin={margin}
            onMargin={setMargin}
            typed={typed}
            onType={setTyped}
          />
          {tariff ? (
            <NearTripSection state={nearTrip} contractVa={tariff.powerVa} />
          ) : (
            <section className="card">
              <h2>{texts.nearTrip.title}</h2>
              <p className="hint">
                <Link to="/definicoes#tarifario">{texts.nearTrip.noTariff}</Link>
              </p>
            </section>
          )}
        </>
      )}
      {ready && meter && view === 'peaks' && (
        <>
          <PowerDayChart
            meter={meter.meter}
            tariff={tariff}
            plug={!isHouseMeter(meter.meter, energy.devices)}
          />
          {rows && <YearSection rows={rows} tariff={tariff} />}
          <TopSection meter={meter} tariff={tariff} />
        </>
      )}

      <div className="page-how">
        <HowItWorks>
          <ul className="hint caveats">
            {view === 'recommendation' && <li>{texts.peakInfo}</li>}
            {texts.caveats.map((caveat) => (
              <li key={caveat}>{caveat}</li>
            ))}
          </ul>
        </HowItWorks>
      </div>
    </>
  );
}
