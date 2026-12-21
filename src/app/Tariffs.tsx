// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * "Tarifários": the last 12 months of real consumption priced with every ERSE
 * offer at the contracted power, against the current contract, and how much
 * would have to move to the empty period for bi- or tri-hourly to pay off.
 * Calculation: src/domain/compare.ts.
 */
import { CardTitle } from '../components/CardTitle';
import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import {
  annualUsage,
  withoutTwins,
  type ShownOffer,
  compareOffers,
  costWithMoved,
  type AnnualUsage,
  type Comparison,
  type OfferResult,
  type EnergyAdjust,
  type Shift,
} from '../domain/compare';
import type { Cost, EnergyByPeriod } from '../domain/electricity-cost';
import type { BillingPeriod, Cycle, MeterPeriod, TariffInput } from '../domain/tariff';
import type { RecentAppliances } from '../nilm/recent';
import type { HouseholdEnergy } from './household-energy';
import { useRecentAppliances } from './use-recent-appliances';
import type { Offer } from '../domain/erse';
import { dynamicAdjust, indexedKind, profileEffect, type ProfileEffect } from '../domain/indexed';
import type { OmieFile } from '../domain/omie';
import { HowItWorks } from '../components/HowItWorks';
import { t } from '../i18n/pt-PT';
import {
  formatCents,
  formatWholeEuros,
  formatPricePerDay,
  formatPricePerKwh,
  omieToMicro,
} from '../lib/money';
import { formatLocalDate, lisbonToday, type LocalDate } from '../lib/time';
import { formatKva, formatKwh } from '../lib/units';
import { fetchOffers, fetchOmie } from './api';
import { MarketHours } from './MarketHours';
import { lastYear, useHouseholdEnergy } from './household-energy';
import { meterLabel } from './meters';
import { useSession } from './session';
import { MeterSelect } from './MeterSelect';
import { PageTabs } from './PageTabs';
import { SummaryCard, SummaryCards } from '../components/SummaryCards';
import { SocialTariff } from './SocialTariff';
import { CarCharging } from './CarCharging';
import { SolarPanels } from './SolarPanels';
import { isLocal } from '../local/mode';
import { optionLabel } from './offer-label';

const texts = t.tariffs;
/** Offers shown at first, and how many more each "Ver mais" adds. */
const FIRST_SHOWN = 5;
const MORE_SHOWN = 10;

/** Wh per year in each meter period of a cycle, from the recent days' machines. */
function machinesPerYear(recent: RecentAppliances, cycle: Cycle): Record<MeterPeriod, number> {
  const days = recent.days.length;
  const sum = { empty: 0, full: 0, peak: 0 };
  for (const item of recent.appliances) {
    if (!item.shiftable || !item.periods) continue;
    for (const period of ['empty', 'full', 'peak'] as const)
      sum[period] += item.periods[cycle][period];
  }
  const year = (wh: number) => (days === 0 ? 0 : Math.round((wh * 365) / days));
  return { empty: year(sum.empty), full: year(sum.full), peak: year(sum.peak) };
}

/** "Tarifários": what bi- or tri-hourly would cost with the machines the app recognised in empty. */
function Machines({
  comparison,
  usage,
  tariff,
  energy,
  adjust,
}: {
  comparison: Comparison;
  usage: AnnualUsage;
  tariff: TariffInput;
  energy: HouseholdEnergy;
  adjust: EnergyAdjust | undefined;
}) {
  const { active, recent } = useRecentAppliances(energy);
  if (active && !recent) return null;
  const machines = recent?.appliances.filter((item) => item.shiftable && item.periods) ?? [];
  if (!recent || machines.length === 0) return <p className="hint">{texts.machinesNone}</p>;
  const names = machines.map((item) => item.label).join(', ');
  const daily = machinesPerYear(recent, 'daily');
  const outside = daily.full + daily.peak;
  // Under 1 kWh a year outside the empty period: nothing to move.
  if (outside < 1000) return <p>{texts.machinesAlready(names)}</p>;
  return (
    <>
      <h3>{texts.machinesTitle}</h3>
      <p>{texts.machinesIntro(names, formatKwh(outside, 0), recent.days.length)}</p>
      <ul>
        {(['bi', 'tri'] as const).map((option) => {
          const shift = comparison.shift[option];
          if (!shift) return null;
          const cents = costWithMoved(
            shift,
            usage,
            tariff,
            machinesPerYear(recent, shift.best.cycle),
            adjust,
          );
          if (cents === null) return null;
          const difference = comparison.currentCents - cents;
          return (
            <li key={option}>
              {texts.machinesLine(
                t.settings.tariff.options[option],
                shift.best.offer.supplier,
                formatCents(cents),
                formatCents(Math.abs(difference)),
                difference > 0,
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

const MONTH = new Intl.DateTimeFormat('pt-PT', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthName = (month: string) => MONTH.format(new Date(`${month}-15T12:00:00Z`));
const perKwh = (centsPerMwh: number) => formatPricePerKwh(omieToMicro(centsPerMwh));

/** "Tarifários": what the hours the household consumes mean for the offers indexed to the OMIE. */
function Indexed({ effect, offers }: { effect: ProfileEffect; offers: readonly Offer[] }) {
  const words = texts.indexed;
  const pct = effect.average > 0 ? Math.round((effect.weighted / effect.average - 1) * 100) : 0;
  const weighted = perKwh(effect.weighted);
  const average = perKwh(effect.average);
  const dynamic = [
    ...new Set(
      offers.filter((offer) => indexedKind(offer) === 'dynamic').map((offer) => offer.supplier),
    ),
  ];
  const sorted = [...effect.months].sort((a, b) => a.average - b.average);
  const low = sorted[0];
  const high = sorted.at(-1);
  return (
    <section className="card form">
      <h2>{words.title}</h2>
      <p>
        {pct > 1
          ? words.dearer(weighted, pct, average)
          : pct < -1
            ? words.cheaper(weighted, -pct, average)
            : words.same(weighted, average)}
      </p>
      {low && high && effect.months.length > 1 && (
        <p>
          {words.months(
            perKwh(low.average),
            monthName(low.month),
            perKwh(high.average),
            monthName(high.month),
          )}
        </p>
      )}
      <HowItWorks>
        <ul className="hint caveats">
          <li>{words.how}</li>
          {dynamic.length > 0 && <li>{words.dynamic(dynamic.join(', '))}</li>}
          <li>{words.others}</li>
          <li>{words.losses}</li>
          <li>{words.source}</li>
        </ul>
      </HowItWorks>
    </section>
  );
}

/** "Potência: 0,4532 €/dia · Vazio: 0,105 €/kWh · …": the prices, without VAT. */
function PriceLine({
  fixedPerDay,
  energyPrices,
}: {
  fixedPerDay: number;
  energyPrices: Partial<Record<BillingPeriod, number>>;
}) {
  const periods = Object.keys(energyPrices) as BillingPeriod[];
  return (
    <p className="offer-price-line">
      {[
        texts.prices.item(texts.prices.power, formatPricePerDay(fixedPerDay)),
        ...periods.map((period) =>
          texts.prices.item(
            t.settings.tariff.periods[period],
            formatPricePerKwh(energyPrices[period] ?? 0),
          ),
        ),
      ].join(' · ')}
    </p>
  );
}

/** What each part of the bill costs in the year, under "Ver as contas do ano". */
function YearDetails({
  cost,
  energyPrices,
  energy,
  fixedPerDay,
  note,
}: {
  cost: Cost;
  energyPrices: Partial<Record<BillingPeriod, number>>;
  energy: EnergyByPeriod;
  fixedPerDay: number;
  note: string;
}) {
  const prices = texts.prices;
  const periods = Object.keys(energyPrices) as BillingPeriod[];
  return (
    <details className="offer-prices">
      <summary>{prices.toggle}</summary>
      <dl>
        <div>
          <dt>{prices.power}</dt>
          <dd>{formatPricePerDay(fixedPerDay)}</dd>
          <dd>{prices.perYear(formatCents(cost.powerCents))}</dd>
        </div>
        <div>
          <dt>{prices.energy}</dt>
          {periods.map((period) => (
            <dd key={period}>
              {prices.energyLine(
                period === 'simple' ? null : t.settings.tariff.periods[period],
                formatPricePerKwh(energyPrices[period] ?? 0),
                formatKwh(energy[period] ?? 0, 0),
              )}
            </dd>
          ))}
          <dd>{prices.perYear(formatCents(cost.energyCents))}</dd>
        </div>
        <div>
          <dt>{prices.taxes}</dt>
          <dd>{prices.perYear(formatCents(cost.taxesCents))}</dd>
        </div>
        {cost.servicesCents > 0 && (
          <div>
            <dt>{prices.services}</dt>
            <dd>{prices.perYear(formatCents(cost.servicesCents))}</dd>
          </div>
        )}
      </dl>
      <p className="hint">{note}</p>
    </details>
  );
}

/** "€ /ano": the amount large, the unit small. */
function Amount({ cents }: { cents: number }) {
  return (
    <p className="compare-amount">
      {formatCents(cents)}
      <span>{texts.perYearUnit}</span>
    </p>
  );
}

type TagKind = 'gas' | 'loyalty' | 'services' | 'indexed';

/** Outline icons for the tags (24×24, stroke follows the text colour). */
const TAG_PATHS: Record<TagKind, string[]> = {
  // Flame
  gas: ['M12 22a6 6 0 0 0 6-6c0-4-3-6-4-10-2 2-3 4-3 6-1-1-2-2-2-4-2 2-3 5-3 8a6 6 0 0 0 6 6z'],
  // Padlock
  loyalty: ['M6 11h12v10H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  // A plus in a box: a service that comes with the offer
  services: ['M4 4h16v16H4z', 'M12 8v8M8 12h8'],
  // A rising and falling line: the price follows the market
  indexed: ['M3 17l5-6 4 3 5-7 4 4', 'M3 21h18'],
};

function TagIcon({ kind }: { kind: TagKind }) {
  return (
    <svg
      className="tag-icon"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {TAG_PATHS[kind].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** What sets an offer apart, as tags: gas, loyalty, services, indexed prices. */
function offerTags(result: OfferResult, alsoGas: boolean): [TagKind, string][] {
  const { offer } = result;
  const tags = texts.tags;
  const list: ([TagKind, string] | false)[] = [
    alsoGas ? ['gas', tags.alsoGas] : offer.supply === 'DUAL' && ['gas', tags.dual],
    offer.loyalty && ['loyalty', tags.loyalty],
    offer.servicesPerYearWithVat > 0 && ['services', tags.services],
    offer.indexedPrices && [
      'indexed',
      result.adjusted
        ? tags.dynamic
        : indexedKind(offer) === 'average'
          ? tags.average
          : tags.indexed,
    ],
  ];
  return list.filter((tag): tag is [TagKind, string] => tag !== false);
}

/** One offer: name, supplier and option, the year, the saving, prices, tags and its page. */
function OfferCard({ result, alsoGas }: ShownOffer) {
  const tags = offerTags(result, alsoGas);
  return (
    <li className="offer">
      <div className="offer-head">
        <div>
          <strong>{result.offer.name}</strong>
          <span className="hint">
            {result.offer.supplier} · {optionLabel(result)}
          </span>
        </div>
        <Amount cents={result.annualCents} />
      </div>
      {result.savingCents > 0 ? (
        <p className="offer-saving">{texts.saving(formatCents(result.savingCents))}</p>
      ) : (
        <p className="hint offer-dearer">{texts.dearer(formatCents(-result.savingCents))}</p>
      )}
      <PriceLine fixedPerDay={result.fixedPerDay} energyPrices={result.energyPrices} />
      {tags.length > 0 && (
        <ul className="offer-tags">
          {tags.map(([kind, tag]) => (
            <li key={tag}>
              <TagIcon kind={kind} />
              {tag}
            </li>
          ))}
        </ul>
      )}
      <YearDetails
        cost={result.cost}
        energyPrices={result.energyPrices}
        energy={result.energy}
        fixedPerDay={result.fixedPerDay}
        note={result.adjusted ? `${texts.prices.note} ${texts.prices.adjusted}` : texts.prices.note}
      />
      {result.offer.links.offer && (
        <a className="offer-sheet" href={result.offer.links.offer} rel="noreferrer" target="_blank">
          {texts.sheet}
        </a>
      )}
    </li>
  );
}

function ShiftLine({ option, shift }: { option: 'bi' | 'tri'; shift: Shift | null }) {
  const name = t.settings.tariff.options[option];
  if (!shift) return <li>{texts.shiftNever(name)}</li>;
  if (shift.neededWh === 0) {
    return <li>{texts.shiftAlready(name, shift.best.offer.supplier)}</li>;
  }
  const pct = Math.round((shift.neededWh * 100) / shift.movableWh);
  return (
    <li>
      {texts.shiftNeeded(
        name,
        formatKwh(shift.neededWh, 0),
        formatKwh(Math.round(shift.neededWh / 12), 0),
        pct,
        shift.best.offer.supplier,
      )}
    </li>
  );
}

/**
 * The cards at the top of "Ofertas": what the contract costs a year, the best
 * offer, the year's energy and the share in empty hours, each a link to the
 * detail.
 */
function TariffsSummary({
  currentCents,
  contractLine,
  best,
  totalWh,
  days,
  split,
}: {
  currentCents: number;
  contractLine: string;
  best: OfferResult | null;
  totalWh: number;
  /** The days measured, when the year is extrapolated from fewer. */
  days: number | null;
  split: { empty: number; full: number; peak: number };
}) {
  const summary = texts.summary;
  const pct = (wh: number) => Math.round((wh * 100) / Math.max(1, totalWh));
  const saving = best !== null && best.savingCents > 0;
  return (
    <SummaryCards label={summary.label}>
      <SummaryCard
        icon="bill"
        label={texts.currentTitle}
        value={summary.perYear(formatWholeEuros(currentCents))}
        detail={contractLine}
        to="/tarifarios#contrato"
      />
      <SummaryCard
        icon="tag"
        label={saving ? summary.canSave : summary.best}
        value={saving ? summary.perYear(formatWholeEuros(best.savingCents)) : summary.yours}
        detail={saving ? summary.offer(best.offer.name, best.offer.supplier) : summary.noneCheaper}
        tone={saving ? 'saving' : 'neutral'}
        to="/tarifarios#ofertas"
      />
      <SummaryCard
        icon="chart"
        label={summary.usage}
        value={formatKwh(totalWh, 0)}
        detail={days === null ? summary.lastYear : summary.estimated(days)}
        to="/consumo#consumo-grafico"
      />
      <SummaryCard
        icon="night"
        label={summary.empty}
        value={`${pct(split.empty)} %`}
        detail={summary.others(pct(split.full), pct(split.peak))}
        to="/tarifarios/horas"
      />
    </SummaryCards>
  );
}

/** The page's views: its tabs, each at its own address. */
export type TariffsView = 'offers' | 'hours' | 'simulate';

function TariffsTabs() {
  const tabs = texts.tabs;
  return (
    <PageTabs
      label={tabs.label}
      tabs={[
        { to: '/tarifarios', label: tabs.offers, end: true },
        { to: '/tarifarios/horas', label: tabs.hours },
        { to: '/tarifarios/simular', label: tabs.simulate },
      ]}
    />
  );
}

const LEAD: Record<TariffsView, string> = {
  offers: texts.intro,
  hours: texts.hoursIntro,
  simulate: texts.simulateIntro,
};

export function Tariffs({ view = 'offers' }: { view?: TariffsView }) {
  // Notifications sent before the tabs point at "#amanha" on the first one.
  const { hash } = useLocation();
  if (view === 'offers' && hash === '#amanha')
    return <Navigate to="/tarifarios/horas#amanha" replace />;
  return <TariffsPage view={view} />;
}

function TariffsPage({ view }: { view: TariffsView }) {
  const { me } = useSession();
  const energy = useHouseholdEnergy();
  const { window, tariff, meters, devices, meter } = energy;
  const error = energy.error ?? (energy.tariffsFailed ? t.errors.unavailable : null);
  const [offers, setOffers] = useState<Offer[] | null | 'none'>(null);
  const [offersDate, setOffersDate] = useState<LocalDate | null>(null);
  const [omie, setOmie] = useState<OmieFile | null>(null);
  const [filters, setFilters] = useState({ option: 'all', noLoyalty: false, noServices: false });
  const [shown, setShown] = useState(FIRST_SHOWN);

  useEffect(() => {
    let active = true;
    void fetchOffers().then((file) => {
      if (!active) return;
      setOffers(file ? file.offers : 'none');
      setOffersDate(file ? (file.dataDate as LocalDate) : null);
    });
    // Without the OMIE prices, indexed offers keep the ERSE estimate.
    void fetchOmie().then((file) => {
      if (active) setOmie(file);
    });
    return () => {
      active = false;
    };
  }, []);

  // The last 365 days (the window starts earlier, for the monthly report).
  const all = energy.quarters;
  const quarters = useMemo(() => (all ? lastYear(all, window) : null), [all, window]);
  const usage = useMemo(
    () => (quarters && tariff ? annualUsage(quarters, tariff.periodsMap) : null),
    [quarters, tariff],
  );
  const effect = useMemo(
    () => (quarters && tariff && omie ? profileEffect(quarters, omie, tariff.periodsMap) : null),
    [quarters, tariff, omie],
  );
  const adjust = useMemo(() => dynamicAdjust(effect), [effect]);
  const comparison = useMemo(() => {
    if (!usage || !tariff || !Array.isArray(offers)) return null;
    const chosen = offers.filter(
      (offer) =>
        (!filters.noLoyalty || !offer.loyalty) &&
        (!filters.noServices || offer.servicesPerYearWithVat === 0),
    );
    return compareOffers({ usage, current: tariff, offers: chosen, today: lisbonToday(), adjust });
  }, [usage, tariff, offers, filters.noLoyalty, filters.noServices, adjust]);

  const header = (
    <>
      <h1>{texts.title}</h1>
      <TariffsTabs />
      <p className="lead">{LEAD[view]}</p>
    </>
  );
  if (error) {
    return (
      <>
        {header}
        <p className="error">{error}</p>
      </>
    );
  }
  if (tariff === undefined || meters === null) {
    return (
      <>
        {header}
        <p className="hint">{t.loading}</p>
      </>
    );
  }
  if (tariff === null) {
    return (
      <>
        {header}
        <p>
          {texts.noTariff} <Link to="/definicoes#tarifario">{texts.toSettings}</Link>
        </p>
      </>
    );
  }
  if (meters.length === 0) {
    return (
      <>
        {header}
        <p>
          {texts.noData} <Link to="/definicoes#dados">{texts.toSettings}</Link>
        </p>
      </>
    );
  }

  const twinless = withoutTwins(comparison?.results ?? []);
  const results = twinless.filter(
    ({ result }) => filters.option === 'all' || result.option === filters.option,
  );
  const best = twinless[0]?.result;
  const split = usage?.byCycle.daily;

  const meterLine = (
    <div className="form meter-line">
      <MeterSelect energy={energy} label={texts.meter} />
    </div>
  );
  const notes = (
    <div className="page-how">
      <HowItWorks>
        <ul className="hint caveats">
          {view === 'offers' && usage && (
            <li>
              {usage.extrapolated
                ? texts.extrapolated(usage.days)
                : texts.fullYear(meterLabel(meter ?? '', devices, me.householdName))}
            </li>
          )}
          {texts.caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      </HowItWorks>
    </div>
  );

  if (view === 'hours') {
    return (
      <>
        {header}
        {meterLine}
        {!comparison && <p className="hint">{t.loading}</p>}
        {effect && Array.isArray(offers) && <Indexed effect={effect} offers={offers} />}
        <MarketHours />
        {comparison && (
          <section className="card form">
            <CardTitle title={texts.shiftTitle} info={texts.shiftIntro} />
            <ul>
              <ShiftLine option="bi" shift={comparison.shift.bi} />
              <ShiftLine option="tri" shift={comparison.shift.tri} />
            </ul>
            {usage && (
              <Machines
                comparison={comparison}
                usage={usage}
                tariff={tariff}
                energy={energy}
                adjust={adjust}
              />
            )}
          </section>
        )}
        {comparison && notes}
      </>
    );
  }

  if (view === 'simulate') {
    return (
      <>
        {header}
        {meterLine}
        {!(usage && Array.isArray(offers)) && <p className="hint">{t.loading}</p>}
        {usage && Array.isArray(offers) && (
          <CarCharging usage={usage} tariff={tariff} offers={offers} />
        )}
        {usage &&
          quarters &&
          Array.isArray(offers) &&
          (isLocal() ? (
            <section className="card">
              <h2>{t.tariffs.solar.title}</h2>
              <p className="hint">{t.local.solar}</p>
            </section>
          ) : (
            <SolarPanels quarters={quarters} tariff={tariff} offers={offers} />
          ))}
        {usage && Array.isArray(offers) && notes}
      </>
    );
  }

  const contractLine = [
    tariff.supplier ?? texts.yourContract,
    t.settings.tariff.options[tariff.option],
    formatKva(tariff.powerVa),
  ].join(' · ');
  return (
    <>
      {header}
      {meterLine}
      {!quarters && <p className="hint">{t.loading}</p>}
      {quarters && !usage && <p>{texts.tooLittle}</p>}
      {comparison && usage && split && (
        <TariffsSummary
          currentCents={comparison.currentCents}
          contractLine={contractLine}
          best={best ?? null}
          totalWh={usage.totalWh}
          days={usage.extrapolated ? usage.days : null}
          split={split}
        />
      )}
      {comparison && (
        <section className="card form" id="contrato">
          <h2>{texts.currentTitle}</h2>
          <div className="compare-current">
            <p>{contractLine}</p>
            <PriceLine fixedPerDay={tariff.fixedPerDay} energyPrices={tariff.energy} />
            <p className="hint">{texts.currentHint}</p>
            <YearDetails
              cost={comparison.currentCost}
              energyPrices={tariff.energy}
              energy={comparison.currentEnergy}
              fixedPerDay={tariff.fixedPerDay}
              note={texts.prices.currentNote}
            />
          </div>
        </section>
      )}

      {offers === 'none' && <p className="error">{texts.noOffers}</p>}

      {comparison && (
        <>
          <section className="card form" id="ofertas">
            <h2>{texts.offersTitle}</h2>
            <div className="filters">
              <label>
                {texts.option}
                <select
                  value={filters.option}
                  onChange={(event) => setFilters({ ...filters, option: event.target.value })}
                >
                  <option value="all">{texts.allOptions}</option>
                  <option value="simple">{t.settings.tariff.options.simple}</option>
                  <option value="bi">{t.settings.tariff.options.bi}</option>
                  <option value="tri">{t.settings.tariff.options.tri}</option>
                </select>
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={filters.noLoyalty}
                  onChange={(event) => setFilters({ ...filters, noLoyalty: event.target.checked })}
                />
                {texts.noLoyalty}
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={filters.noServices}
                  onChange={(event) => setFilters({ ...filters, noServices: event.target.checked })}
                />
                {texts.noServices}
              </label>
            </div>
            <p className="hint">{texts.count(results.length)}</p>
            {offersDate && (
              <p className="hint">{texts.offersSource(formatLocalDate(offersDate))}</p>
            )}
            <ol className="offers">
              {results.slice(0, shown).map(({ result, alsoGas }) => (
                <OfferCard
                  key={`${result.offer.id}:${result.option}`}
                  result={result}
                  alsoGas={alsoGas}
                />
              ))}
            </ol>
            {(results.length > shown || shown > FIRST_SHOWN) && (
              <p className="list-toggle">
                {results.length > shown && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setShown(shown + MORE_SHOWN)}
                  >
                    {texts.showMore(Math.min(MORE_SHOWN, results.length - shown))}
                  </button>
                )}
                {shown > FIRST_SHOWN && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setShown(FIRST_SHOWN)}
                  >
                    {texts.showLess(FIRST_SHOWN)}
                  </button>
                )}
              </p>
            )}
          </section>

          <SocialTariff
            tariff={tariff}
            cost={comparison.currentCost}
            energy={comparison.currentEnergy}
          />

          {notes}
        </>
      )}
    </>
  );
}
