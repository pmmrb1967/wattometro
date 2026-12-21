// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * "Qualidade": outages of the year against the zone's standard, voltage per week
 * and episodes outside the band. Printed (or saved as PDF) it is a factual report
 * to attach to a complaint: dates, values and the sources of the limits.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  mondayOf,
  outagesFromBoots,
  QUALITY_ZONES,
  VOLTAGE_LIMITS,
  voltageEpisodes,
  weeklyCompliance,
  yearSummary,
  type Outage,
  type QualityZone,
} from '../domain/voltage';
import {
  COMPENSATION_MINIMUM_CENTS,
  outageCompensation,
  type Compensation,
} from '../domain/compensation';
import { complaintGrounds, type ComplaintGrounds } from '../domain/complaint';
import { tariffOn } from '../domain/tariff';
import voltageData from '../data/voltage.json';
import { HowItWorks } from '../components/HowItWorks';
import { SummaryCard, SummaryCards } from '../components/SummaryCards';
import { InfoTip } from '../components/InfoTip';
import { AddShellyLink } from './AddShellyLink';
import { PlugWiringSection } from './PlugWiringSection';
import { t } from '../i18n/pt-PT';
import {
  formatDuration,
  formatLisbonDateTime,
  formatLocalDate,
  lisbonDate,
  lisbonParts,
  lisbonToday,
  startOfLisbonDay,
} from '../lib/time';
import { formatCents } from '../lib/money';
import { formatVolts, type Wh } from '../lib/units';
import {
  fetchBoots,
  fetchDevices,
  fetchEnergyMeters,
  fetchQuality,
  fetchTariffs,
  saveQualityZone,
  setBootExcluded,
  type Boot,
  type Quality as QualityData,
} from './api';
import { failureText, useSession } from './session';
import { StatusLine, type Status } from './StatusLine';

const texts = t.quality;
const WEEK_CHOICES = [1, 4, 12] as const;
const DAY = 86_400;

const nowSeconds = () => Math.floor(Date.now() / 1000);

function meterName(meter: string, devices: QualityData['devices']): string {
  const [deviceId, channel] = meter.split(':');
  const name = devices.find((device) => device.id === deviceId)?.name ?? deviceId ?? meter;
  return channel && channel !== '0' ? `${name} · ${t.now.channel(Number(channel))}` : name;
}

function ZoneSection({
  zone,
  onChange,
}: {
  zone: QualityZone | null;
  onChange: (zone: QualityZone | null) => void;
}) {
  const { signOut } = useSession();
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  async function change(value: string) {
    const next = (QUALITY_ZONES as string[]).includes(value) ? (value as QualityZone) : null;
    setStatus({ kind: 'busy' });
    const outcome = await saveQualityZone(next);
    if (outcome.ok) {
      onChange(next);
      setStatus({ kind: 'done', text: texts.zone.saved });
      return;
    }
    const text = failureText(outcome, t.errors.unavailable);
    if (text === null) signOut();
    else setStatus({ kind: 'error', text });
  }

  return (
    <div className="form zone-field" id="zona">
      <p className="print-only">
        {texts.zone.title}: {zone ? texts.zone.options[zone] : texts.outages.noZone}
      </p>
      <label className="no-print">
        <span className="has-info">
          {texts.zone.title}
          <InfoTip text={texts.zone.hint} inline />
        </span>
        <select
          value={zone ?? ''}
          disabled={status.kind === 'busy'}
          onChange={(event) => void change(event.target.value)}
        >
          <option value="">{texts.zone.none}</option>
          {QUALITY_ZONES.map((value) => (
            <option key={value} value={value}>
              {texts.zone.options[value]}
            </option>
          ))}
        </select>
      </label>
      <div className="no-print">
        <StatusLine status={status} />
      </div>
    </div>
  );
}

/** What the compensation needs besides the outages; null while unknown. */
interface Contract {
  powerVa: number | null;
  yearEnergyWh: Wh | null;
}

const COMPENSATION = voltageData.compensation;

function CompensationLines({ compensation }: { compensation: Compensation }) {
  const lines = texts.outages.compensation;
  return (
    <>
      <p className="verdict">{lines.estimate(formatCents(compensation.cents))}</p>
      <p className="hint">
        {lines.parts(
          formatCents(compensation.byCountCents),
          compensation.byHoursCents === null ? null : formatCents(compensation.byHoursCents),
        )}
      </p>
      {compensation.capped && compensation.capCents !== null && (
        <p className="hint">{lines.capped(formatCents(compensation.capCents))}</p>
      )}
      <p className="hint">
        {compensation.cents < COMPENSATION_MINIMUM_CENTS ? lines.belowMinimum : lines.paid}
      </p>
      <HowItWorks>
        <p className="hint">
          {lines.how(
            formatCents(COMPENSATION.fcCents),
            // €/kWh is € per kVA and per hour.
            formatCents(COMPENSATION.kcMicroPerKwh / 10_000),
            String(compensation.capYear ?? Object.keys(COMPENSATION.networkMicroPerKwh).at(-1)),
          )}
        </p>
      </HowItWorks>
    </>
  );
}

/** A week's verdict as a mark, its word on hover and for screen readers. */
function ResultMark({ ok }: { ok: boolean }) {
  const word = ok ? texts.voltage.meets : texts.voltage.fails;
  return (
    <span className="result-mark" role="img" aria-label={word} title={word}>
      {ok ? '✓' : '✗'}
    </span>
  );
}

function OutagesSection({
  outages,
  zone,
  year,
  contract,
  onExclude,
  zoneField,
}: {
  outages: Outage[] | null;
  zone: QualityZone | null;
  year: number;
  contract: Contract;
  onExclude: (outage: Outage, excluded: boolean) => void;
  /** The zone's choice: it sets the standard the outages are measured against. */
  zoneField: ReactNode;
}) {
  const inYear = (outages ?? []).filter((outage) => lisbonParts(outage.start).year === year);
  const summary = yearSummary(outages ?? [], year, zone);
  const compensation = outageCompensation(summary, contract.powerVa, contract.yearEnergyWh);
  return (
    <section className="card" id="falhas">
      <h2>{texts.outages.title(year)}</h2>
      {outages === null ? (
        <p className="hint">{t.loading}</p>
      ) : (
        <>
          {/* The counts are on the summary card; the ones left out are said here. */}
          {summary.excludedCount > 0 && (
            <p className="hint">{texts.outages.excluded(summary.excludedCount)}</p>
          )}
          {zoneField}
          {zone && summary.standard ? (
            <>
              <p>
                {texts.outages.standard(
                  zone,
                  summary.standard.interruptions,
                  summary.standard.hours,
                )}
              </p>
              {summary.overCount && <p className="error">{texts.outages.overCount}</p>}
              {summary.overHours && <p className="error">{texts.outages.overHours}</p>}
              {compensation && <CompensationLines compensation={compensation} />}
            </>
          ) : (
            <p className="hint">{texts.outages.noZone}</p>
          )}

          {inYear.length === 0 ? (
            <p>{texts.outages.none}</p>
          ) : (
            <div className="table-wrap">
              <table className="table stacked">
                <thead>
                  <tr>
                    <th>{texts.outages.columns.start}</th>
                    <th>{texts.outages.columns.end}</th>
                    <th>{texts.outages.columns.duration}</th>
                    <th>{texts.outages.columns.kind}</th>
                    <th>{texts.outages.columns.count}</th>
                  </tr>
                </thead>
                <tbody>
                  {inYear.map((outage) => (
                    <tr key={outage.start} className={outage.excluded ? 'muted' : undefined}>
                      <td>{formatLisbonDateTime(outage.start)}</td>
                      <td data-label={texts.outages.columns.end}>
                        {formatLisbonDateTime(outage.end)}
                      </td>
                      <td data-label={texts.outages.columns.duration}>
                        {formatDuration(outage.seconds)}
                      </td>
                      <td data-label={texts.outages.columns.kind}>
                        {outage.long ? texts.outages.kindLong : texts.outages.kindShort}
                      </td>
                      <td data-label={texts.outages.columns.count}>
                        <input
                          type="checkbox"
                          className="no-print"
                          aria-label={texts.outages.exclude}
                          checked={!outage.excluded}
                          onChange={(event) => onExclude(outage, !event.target.checked)}
                        />
                        {outage.excluded && (
                          <span className="print-only">{texts.outages.notCounted}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <HowItWorks>
            <ul className="hint caveats">
              {texts.outages.caveats.map((caveat) => (
                <li key={caveat}>{caveat}</li>
              ))}
            </ul>
          </HowItWorks>
        </>
      )}
    </section>
  );
}

function MeterVoltage({
  name,
  intervals,
  outside,
  outages,
  minMinutes,
}: {
  name: string;
  intervals: QualityData['intervals'][number]['intervals'];
  outside: QualityData['outside'][number]['minutes'];
  outages: Outage[];
  minMinutes: number;
}) {
  const weeks = weeklyCompliance(
    intervals.map(([ts, , avgDv]) => ({ ts, avgDv })),
    outages,
    VOLTAGE_LIMITS,
  );
  const episodes = voltageEpisodes(
    outside.map(([ts, minDv, maxDv]) => ({ ts, minDv, maxDv })),
    VOLTAGE_LIMITS,
    minMinutes,
  );
  const columns = texts.voltage.weekColumns;
  const episodeColumns = texts.voltage.episodeColumns;
  return (
    <>
      <h3>{name}</h3>
      <div className="table-wrap">
        <table className="table stacked">
          <thead>
            <tr>
              <th>{columns.week}</th>
              <th>{columns.evaluated}</th>
              <th>{columns.outside}</th>
              <th>{columns.result}</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week.week}>
                <td>{formatLocalDate(week.week)}</td>
                <td className="has-info" data-label={columns.evaluated}>
                  {texts.voltage.evaluated(week.evaluated, week.expected)}
                  {week.excluded > 0 && (
                    <InfoTip text={texts.voltage.excluded(week.excluded)} inline />
                  )}
                </td>
                <td data-label={columns.outside}>{week.outsideBand}</td>
                <td
                  className={week.meetsBand && week.meetsLimits ? 'success' : 'error'}
                  data-label={columns.result}
                >
                  {week.meetsBand && week.meetsLimits ? (
                    <ResultMark ok />
                  ) : (
                    <>
                      <ResultMark ok={false} />{' '}
                      {[
                        !week.meetsBand && texts.voltage.failsBand,
                        !week.meetsLimits && texts.voltage.failsLimits,
                      ]
                        .filter(Boolean)
                        .join('; ')}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h4>{texts.voltage.episodesTitle}</h4>
      {episodes.length === 0 ? (
        <p className="hint">{texts.voltage.noEpisodes}</p>
      ) : (
        <div className="table-wrap">
          <table className="table stacked">
            <thead>
              <tr>
                <th>{episodeColumns.start}</th>
                <th>{episodeColumns.duration}</th>
                <th>{episodeColumns.kind}</th>
                <th>{episodeColumns.value}</th>
              </tr>
            </thead>
            <tbody>
              {episodes.map((episode) => (
                <tr key={`${episode.kind}:${episode.start}`}>
                  <td>{formatLisbonDateTime(episode.start)}</td>
                  <td data-label={episodeColumns.duration}>
                    {formatDuration(episode.end - episode.start)}
                  </td>
                  <td data-label={episodeColumns.kind}>
                    {episode.kind === 'low' ? texts.voltage.low : texts.voltage.high}
                  </td>
                  <td data-label={episodeColumns.value}>{formatVolts(episode.extremeDv)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** The letter citing the grounds, in the words of src/i18n. */
function complaintLetter(
  grounds: ComplaintGrounds,
  house: string,
  zone: QualityZone | null,
): string {
  const lines = texts.complaint;
  const band = {
    low: formatVolts(VOLTAGE_LIMITS.lowDv),
    high: formatVolts(VOLTAGE_LIMITS.highDv),
    floor: formatVolts(VOLTAGE_LIMITS.floorDv),
  };
  const { outages } = grounds;
  return lines.letter({
    house,
    band,
    weeks: grounds.weeks.map((week) =>
      lines.week(
        formatLocalDate(week.week),
        week.outsideBand,
        week.evaluated,
        week.outsideLimits,
        band,
      ),
    ),
    low:
      grounds.low &&
      lines.low(
        grounds.low.count,
        formatVolts(grounds.low.extremeDv),
        formatLisbonDateTime(grounds.low.at),
        band,
      ),
    high:
      grounds.high &&
      lines.high(
        grounds.high.count,
        formatVolts(grounds.high.extremeDv),
        formatLisbonDateTime(grounds.high.at),
        band,
      ),
    outages:
      outages?.standard && zone
        ? lines.outages(
            outages.year,
            outages.longCount,
            formatDuration(outages.longSeconds),
            zone,
            outages.standard.interruptions,
            outages.standard.hours,
          )
        : null,
  });
}

/**
 * "Reclamar": the steps (RQS art. 66.º, 124.º, 125.º) and a letter with the facts,
 * editable, copied or printed after the report. Nothing to send when there are no grounds.
 */
function ComplaintSection({
  grounds,
  house,
  zone,
}: {
  grounds: ComplaintGrounds | null;
  house: string;
  zone: QualityZone | null;
}) {
  const lines = texts.complaint;
  const generated = grounds ? complaintLetter(grounds, house, zone) : '';
  // The user's edits, kept while the facts behind them stay the same.
  const [edited, setEdited] = useState<{ from: string; text: string } | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const letter = edited?.from === generated ? edited.text : generated;

  function copy() {
    void navigator.clipboard.writeText(letter).then(
      () => setStatus({ kind: 'done', text: lines.copied }),
      () => setStatus({ kind: 'error', text: lines.copyFailed }),
    );
  }

  if (!grounds) {
    return (
      <section className="card no-print" id="reclamar">
        <h2>{lines.title}</h2>
        <p className="hint">{lines.nothing}</p>
      </section>
    );
  }
  return (
    <>
      <section className="card form no-print" id="reclamar">
        <h2>{lines.title}</h2>
        <p className="lead">{lines.intro}</p>
        <ol className="steps">
          {lines.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <label>
          {lines.letterLabel}
          <textarea
            className="complaint-letter"
            rows={16}
            value={letter}
            onChange={(event) => setEdited({ from: generated, text: event.target.value })}
          />
        </label>
        <button type="button" className="secondary" onClick={copy}>
          {lines.copy}
        </button>
        <StatusLine status={status} />
      </section>
      <section className="print-only complaint-print">
        <h2>{lines.letterTitle}</h2>
        <p className="complaint-text">{letter}</p>
      </section>
    </>
  );
}

/** The page's conclusion first: outages against the zone, the voltage against the standard. */
/**
 * The cards at the top of the page: the year's outages, the zone's standard,
 * the voltage over the period chosen and, when there are grounds, the
 * complaint, each a link to its section.
 */
function QualitySummary({
  data,
  outages,
  zone,
  year,
  weeks,
}: {
  data: QualityData | null;
  outages: Outage[] | null;
  zone: QualityZone | null;
  year: number;
  weeks: number;
}) {
  if (outages === null || data === null) return null;
  const summary = yearSummary(outages, year, zone);
  const over = summary.overCount || summary.overHours;
  const failing = data.intervals.reduce(
    (count, { intervals }) =>
      count +
      weeklyCompliance(
        intervals.map(([ts, , avgDv]) => ({ ts, avgDv })),
        outages,
        VOLTAGE_LIMITS,
      ).filter((week) => !week.meetsBand || !week.meetsLimits).length,
    0,
  );
  const cards = texts.summary;
  return (
    <SummaryCards label={cards.label}>
      <SummaryCard
        icon="outage"
        label={cards.outages(year)}
        value={cards.long(summary.longCount)}
        detail={cards.outagesDetail(summary.shortCount, formatDuration(summary.longSeconds))}
        tone={over ? 'attention' : 'neutral'}
        to="/qualidade#falhas"
      />
      {zone && summary.standard ? (
        <SummaryCard
          icon="target"
          label={cards.standard(zone)}
          value={over ? cards.over : cards.within}
          detail={
            over
              ? cards.overHint
              : cards.withinHint(summary.standard.interruptions, summary.standard.hours)
          }
          tone={over ? 'attention' : 'neutral'}
          to="/qualidade#falhas"
        />
      ) : (
        <SummaryCard
          icon="target"
          label={cards.standardNoZone}
          value={cards.noZone}
          detail={cards.noZoneHint}
          to="/qualidade#zona"
        />
      )}
      <SummaryCard
        icon="wave"
        label={cards.voltage(weeks)}
        value={
          data.intervals.length === 0
            ? cards.voltageNoData
            : failing > 0
              ? cards.voltageFails(failing)
              : cards.voltageMeets
        }
        detail={
          data.intervals.length === 0
            ? null
            : failing > 0
              ? cards.voltageFailsHint
              : cards.voltageMeetsHint
        }
        tone={failing > 0 ? 'attention' : 'neutral'}
        to="/qualidade#tensao"
      />
      {(over || failing > 0) && (
        <SummaryCard
          icon="unusual"
          label={cards.complain}
          value={cards.complainValue}
          detail={cards.complainHint}
          tone="attention"
          to="/qualidade#reclamar"
        />
      )}
    </SummaryCards>
  );
}

function VoltageSection({
  data,
  weeks,
  onWeeks,
  outages,
}: {
  data: QualityData | null;
  weeks: number;
  onWeeks: (weeks: number) => void;
  outages: Outage[];
}) {
  const [minMinutes, setMinMinutes] = useState(1);
  return (
    <section className="card" id="tensao">
      <h2>{texts.voltage.title}</h2>
      <p className="hint">
        {texts.voltage.limits(
          formatVolts(VOLTAGE_LIMITS.lowDv),
          formatVolts(VOLTAGE_LIMITS.highDv),
          formatVolts(VOLTAGE_LIMITS.floorDv),
        )}
      </p>
      <div className="form inline-fields no-print">
        <label>
          {texts.voltage.period}
          <select value={weeks} onChange={(event) => onWeeks(Number(event.target.value))}>
            {WEEK_CHOICES.map((value) => (
              <option key={value} value={value}>
                {texts.voltage.weeks(value)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {texts.voltage.minMinutes}
          <input
            type="number"
            min={1}
            max={60}
            value={minMinutes}
            onChange={(event) =>
              setMinMinutes(Math.max(1, Math.floor(Number(event.target.value)) || 1))
            }
          />
        </label>
      </div>
      {data === null ? (
        <p className="hint">{t.loading}</p>
      ) : data.intervals.length === 0 ? (
        <p>{texts.voltage.noData}</p>
      ) : (
        data.intervals.map(({ meter, intervals }) => (
          <MeterVoltage
            key={meter}
            name={meterName(meter, data.devices)}
            intervals={intervals}
            outside={data.outside.find((item) => item.meter === meter)?.minutes ?? []}
            outages={outages}
            minMinutes={minMinutes}
          />
        ))
      )}
      {data?.outsideTruncated && <p className="error">{texts.voltage.truncated}</p>}
      <HowItWorks>
        <ul className="hint caveats">
          {texts.voltage.caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      </HowItWorks>
    </section>
  );
}

export function Quality() {
  const { me, signOut } = useSession();
  const [weeks, setWeeks] = useState(4);
  // Tagged with the period it answers, so a new period shows "loading".
  const [loaded, setLoaded] = useState<{ from: number; quality: QualityData } | null>(null);
  const [zone, setZone] = useState<QualityZone | null>(null);
  const [boots, setBoots] = useState<Boot[] | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [contract, setContract] = useState<Contract>({ powerVa: null, yearEnergyWh: null });
  const [now] = useState(nowSeconds);
  // Without a Shelly nothing here is measured: no zeros that read as "no outages".
  const [shellies, setShellies] = useState<number | null>(null);
  const year = lisbonParts(now).year;

  useEffect(() => {
    let active = true;
    void fetchDevices().then((outcome) => {
      if (active && outcome.ok) setShellies(outcome.devices.length);
    });
    return () => {
      active = false;
    };
  }, []);
  // Whole weeks: from the Monday (weeks − 1) weeks before this one.
  const from = startOfLisbonDay(mondayOf(lisbonDate(now - (weeks - 1) * 7 * DAY)));

  useEffect(() => {
    let active = true;
    void fetchQuality(from, now, VOLTAGE_LIMITS.lowDv, VOLTAGE_LIMITS.highDv).then((outcome) => {
      if (!active) return;
      if (outcome.ok) {
        setLoaded({ from, quality: outcome.quality });
        setZone(outcome.quality.zone);
      } else if (outcome.reason === 'unauthenticated') signOut();
      else setStatus({ kind: 'error', text: t.errors.unavailable });
    });
    return () => {
      active = false;
    };
  }, [from, now, signOut]);

  useEffect(() => {
    let active = true;
    // The year and the voltage period, from a day before so an outage across midnight is whole.
    const start = Math.min(startOfLisbonDay(`${year}-01-01`), from) - DAY;
    void fetchBoots(start, now + 1).then((outcome) => {
      if (!active) return;
      if (outcome.ok) setBoots(outcome.boots);
      else if (outcome.reason === 'unauthenticated') signOut();
      else setStatus({ kind: 'error', text: t.errors.unavailable });
    });
    return () => {
      active = false;
    };
  }, [year, from, now, signOut]);

  useEffect(() => {
    let active = true;
    const today = lisbonToday();
    void Promise.all([
      fetchTariffs(),
      fetchEnergyMeters(startOfLisbonDay(`${year}-01-01`), startOfLisbonDay(today)),
    ]).then(([tariffs, meters]) => {
      if (!active) return;
      const tariff = tariffs.ok ? tariffOn(tariffs.tariffs, today) : null;
      // The delivery point: E-Redes when imported, else the Shelly with the most energy.
      const list = meters.ok ? meters.meters : [];
      const eredes = list.find((item) => item.meter === 'eredes');
      const most = Math.max(0, ...list.map((item) => item.energyWh));
      setContract({
        powerVa: tariff?.powerVa ?? null,
        yearEnergyWh: eredes ? eredes.energyWh : most > 0 ? most : null,
      });
    });
    return () => {
      active = false;
    };
  }, [year]);

  const data = loaded?.from === from ? loaded.quality : null;
  const outages = useMemo(() => (boots ? outagesFromBoots(boots) : null), [boots]);
  // The letter's facts: every meter's weeks and minutes over the voltage period.
  const grounds = useMemo(() => {
    if (!data || !outages) return null;
    const weeks = data.intervals.map(({ intervals }) =>
      weeklyCompliance(
        intervals.map(([ts, , avgDv]) => ({ ts, avgDv })),
        outages,
        VOLTAGE_LIMITS,
      ),
    );
    const episodes = data.outside.flatMap(({ minutes }) =>
      voltageEpisodes(
        minutes.map(([ts, minDv, maxDv]) => ({ ts, minDv, maxDv })),
        VOLTAGE_LIMITS,
        1,
      ),
    );
    return complaintGrounds(weeks, episodes, yearSummary(outages, year, zone));
  }, [data, outages, year, zone]);

  async function exclude(outage: Outage, excluded: boolean) {
    for (const boot of outage.boots) {
      const outcome = await setBootExcluded(boot.deviceId, boot.bootAt, excluded);
      if (!outcome.ok) {
        const text = failureText(outcome, t.errors.unavailable);
        if (text === null) signOut();
        else setStatus({ kind: 'error', text });
        return;
      }
    }
    const changed = new Set(outage.boots.map((boot) => `${boot.deviceId}:${boot.bootAt}`));
    setBoots((list) =>
      (list ?? []).map((boot) =>
        changed.has(`${boot.deviceId}:${boot.bootAt}`) ? { ...boot, excluded } : boot,
      ),
    );
  }

  return (
    <>
      <div className="print-only report-head">
        <h1>{texts.reportTitle}</h1>
        <p>{texts.reportHousehold(me.householdName)}</p>
        <p>{texts.reportPeriod(formatLisbonDateTime(from), formatLisbonDateTime(now))}</p>
        <p>{texts.reportGenerated(formatLisbonDateTime(now))}</p>
      </div>
      <div className="no-print">
        <h1>{texts.title}</h1>
        <p className="lead">{texts.intro}</p>
      </div>
      <StatusLine status={status} />

      {shellies === 0 ? (
        <section className="card">
          <p>{texts.noShelly}</p>
          <AddShellyLink>{t.home.eredes.addShelly}</AddShellyLink>
        </section>
      ) : (
        <>
          <QualitySummary data={data} outages={outages} zone={zone} year={year} weeks={weeks} />
          <OutagesSection
            outages={outages}
            zone={zone}
            year={year}
            contract={contract}
            onExclude={(outage, excluded) => void exclude(outage, excluded)}
            zoneField={<ZoneSection zone={zone} onChange={setZone} />}
          />
          <VoltageSection data={data} weeks={weeks} onWeeks={setWeeks} outages={outages ?? []} />
          <PlugWiringSection />

          <ComplaintSection grounds={grounds} house={me.householdName} zone={zone} />

          <div className="page-how">
            <HowItWorks summary={texts.sourcesTitle}>
              <ul className="hint caveats">
                {texts.sources.map((source) => (
                  <li key={source}>{source}</li>
                ))}
              </ul>
            </HowItWorks>
          </div>

          <section className="card no-print">
            <p className="hint">{texts.printHint}</p>
            <button type="button" className="primary" onClick={() => window.print()}>
              {texts.print}
            </button>
          </section>
        </>
      )}
    </>
  );
}
