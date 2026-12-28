// SPDX-License-Identifier: AGPL-3.0-or-later
/** "Agora": the latest minute and today so far, per Shelly channel. Refreshes every minute. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { applianceCostCents } from '../domain/appliance-cost';
import { SINGLE_PHASE } from '../domain/contracted-power';
import { electricityCost, energyByPeriod } from '../domain/electricity-cost';
import { OPTION_PERIODS, tariffOn, type Tariff } from '../domain/tariff';
import { PowerGauge, TodayEnergy, VoltageRuler } from '../components/Gauges';
import { InfoTip } from '../components/InfoTip';
import { weekdayOf } from '../domain/consumption';
import { typicalSoFar, type TypicalSoFar } from '../domain/typical-day';
import { VOLTAGE_LIMITS } from '../domain/voltage';
import { t } from '../i18n/pt-PT';
import { formatCents } from '../lib/money';
import { formatLisbonTime, lisbonDate, lisbonDayLength, startOfLisbonDay } from '../lib/time';
import { formatKwh, formatPower, formatVolts } from '../lib/units';
import { fetchNow, type Device, type Meter, type Now } from './api';
import { askBeforeOff, pendingOrder, usePlugSwitches } from './plug-switch';
import { PlugToday } from './PlugToday';
import { usePlugLabels } from './plug-labels';
import { useAppliances } from './appliances-store';
import { AnomalyCard } from './Anomalies';
import { EredesHomeCard } from './EredesHomeCard';
import { BillForecastCard } from './BillForecast';
import { ActionValue, HomeActions } from './HomeActions';
import { HomeNotices } from './HomeNotices';
import { useHouseholdEnergy } from './household-energy';
import { useSession } from './session';
import { BackupReminder } from './BackupSection';
import { useEquipment } from './equipment-store';

const REFRESH_MS = 60_000;
/** The script sends every minute: three without news means something is wrong. */
const STALE_SECONDS = 180;
/** A plug at rest sends every 5 minutes (shelly/wattometro-plug.js, plug-0.3.0). */
const PLUG_STALE_SECONDS = 420;
const WARN_DATABASE_SHARE = 0.8;

/** Today's cost so far: energy by period, the day's fixed term and taxes, with VAT. */
function TodayCost({ meter, tariff }: { meter: Meter; tariff: Tariff | null }) {
  if (!tariff) {
    return (
      <dd className="hint">
        <Link to="/definicoes#tarifario">{t.now.noTariff}</Link>
      </dd>
    );
  }
  const energy = energyByPeriod(meter.today.quarters, tariff);
  const cost = electricityCost(energy, 1, tariff);
  const periods = OPTION_PERIODS[tariff.option];
  return (
    <>
      <dd className="has-info">
        {formatCents(cost.totalCents)}
        <InfoTip text={t.now.costNote} inline />
      </dd>
      <dd className="hint">
        <ul className="cost-parts">
          {(
            [
              [t.now.costParts.energy, cost.energyCents],
              [t.now.costParts.power, cost.powerCents],
              [t.now.costParts.taxes, cost.taxesCents],
            ] as const
          ).map(([label, cents]) => (
            <li key={label}>
              <span>{label}:</span>
              <span>{formatCents(cents)}</span>
            </li>
          ))}
        </ul>
      </dd>
      {periods.length > 1 && (
        <dd className="hint">
          {periods
            .map(
              (period) => `${t.settings.tariff.periods[period]} ${formatKwh(energy[period] ?? 0)}`,
            )
            .join(' · ')}
        </dd>
      )}
    </>
  );
}

/**
 * Today's cost and peak as lines of one box, under the month's forecast: for
 * the household's only meter (with several, each card keeps its own).
 */
function TodayBoxes({ meter, tariff }: { meter: Meter; tariff: Tariff | null | undefined }) {
  const { today } = meter;
  let cost = null;
  if (tariff) {
    const energy = energyByPeriod(today.quarters, tariff);
    const total = electricityCost(energy, 1, tariff);
    const periods = OPTION_PERIODS[tariff.option];
    const parts = [
      `${t.now.costParts.energy} ${formatCents(total.energyCents)}`,
      `${t.now.costParts.power} ${formatCents(total.powerCents)}`,
      `${t.now.costParts.taxes} ${formatCents(total.taxesCents)}`,
    ];
    cost = (
      <div className="action">
        <span className="action-title has-info">
          {t.now.cost}
          <InfoTip text={t.now.costNote} inline />
        </span>
        <ActionValue value={formatCents(total.totalCents)} />
        <span className="action-hint">
          {parts.join(' · ')}
          {periods.length > 1 &&
            `. ${periods
              .map(
                (period) =>
                  `${t.settings.tariff.periods[period]} ${formatKwh(energy[period] ?? 0)}`,
              )
              .join(' · ')}`}
        </span>
      </div>
    );
  } else if (tariff === null) {
    cost = (
      <Link to="/definicoes#tarifario" className="action">
        <span className="action-title">{t.now.cost}</span>
        <span className="action-hint">{t.now.noTariff}</span>
      </Link>
    );
  }
  return (
    <section className="actions" aria-label={t.now.today}>
      {cost}
      <Link to="/potencia/picos" className="action">
        <span className="action-title">{t.now.peak}</span>
        <ActionValue
          value={today.powerMaxW === null ? t.now.nothing : formatPower(today.powerMaxW)}
        />
        <span className="action-hint">{t.now.peakHint}</span>
      </Link>
    </section>
  );
}

function MeterCard({
  meter,
  now,
  tariff,
  only,
  typical,
}: {
  meter: Meter;
  now: number;
  /** Today so far on a usual day (the house's data); null without enough of it. */
  typical: TypicalSoFar | null;
  /** The household's only meter: its name would repeat the page's title, so only for screen readers. */
  only: boolean;
  /** undefined while loading. */
  tariff: Tariff | null | undefined;
}) {
  const { latest, today } = meter;
  const silentFor = meter.lastSeenAt === null ? null : now - meter.lastSeenAt;
  return (
    <section className="card meter">
      <h2 className={only ? 'visually-hidden' : undefined}>
        {meter.deviceName}
        {meter.channel > 0 && <span className="hint"> · {t.now.channel(meter.channel)}</span>}
      </h2>

      {meter.lastSeenAt === null ? (
        <p className="error">{t.now.neverSeen}</p>
      ) : (
        silentFor !== null &&
        silentFor > STALE_SECONDS && (
          <p className="error">{t.now.stale(Math.floor(silentFor / 60))}</p>
        )
      )}

      {latest ? (
        <div className={tariff ? 'reading with-gauge' : 'reading'}>
          <span className="reading-label has-info">
            {t.now.power}
            {tariff && <InfoTip text={t.gauges.powerInfo(SINGLE_PHASE.k)} inline />}
          </span>
          {tariff && (
            <PowerGauge
              powerW={latest.powerAvgW}
              peakW={today.powerMaxW}
              contractedVa={tariff.powerVa}
              k={SINGLE_PHASE.k}
            />
          )}
          <span className="reading-value">{formatPower(latest.powerAvgW)}</span>
          <span className="hint">{t.now.minuteAt(formatLisbonTime(latest.ts))}</span>
        </div>
      ) : (
        meter.lastSeenAt !== null && <p className="hint">{t.now.noReadings}</p>
      )}

      <div className="today-energy">
        <div className="today-head">
          <span className="reading-label">{t.now.today}</span>
          <span className="today-value">{formatKwh(today.energyWh, 2)}</span>
        </div>
        <TodayEnergy
          energyWh={today.energyWh}
          typicalWh={typical?.energyWh ?? null}
          quarters={today.quarters}
          dayStart={startOfLisbonDay(lisbonDate(now))}
          dayLength={lisbonDayLength(lisbonDate(now))}
        />
        <span className="hint">
          {typical
            ? t.now.vsUsual(
                Math.round(
                  ((today.energyWh - typical.energyWh) * 100) / Math.max(typical.energyWh, 1),
                ),
                typical.days,
                weekdayOf(lisbonDate(now)),
              )
            : t.now.todayMinutes(today.minutes)}
        </span>
      </div>

      <dl className="stats">
        {!only && tariff !== undefined && (
          <div>
            <dt>{t.now.cost}</dt>
            <TodayCost meter={meter} tariff={tariff} />
          </div>
        )}
        {!only && (
          <div>
            <dt>{t.now.peak}</dt>
            <dd>{today.powerMaxW === null ? t.now.nothing : formatPower(today.powerMaxW)}</dd>
            <dd className="hint">{t.now.peakHint}</dd>
          </div>
        )}
        <div className="stats-wide">
          <dt>{t.now.voltage}</dt>
          <dd>{latest ? formatVolts(latest.voltageAvgDv) : t.now.nothing}</dd>
          {latest && (
            <>
              <dd className="ruler-wrap">
                <VoltageRuler
                  avgDv={latest.voltageAvgDv}
                  minDv={latest.voltageMinDv}
                  maxDv={latest.voltageMaxDv}
                  lowDv={VOLTAGE_LIMITS.lowDv}
                  highDv={VOLTAGE_LIMITS.highDv}
                  nominalDv={VOLTAGE_LIMITS.nominalDv}
                />
              </dd>
              <dd className="hint">
                {t.now.voltageRange(
                  formatVolts(latest.voltageMinDv),
                  formatVolts(latest.voltageMaxDv),
                )}
              </dd>
            </>
          )}
        </div>
      </dl>
    </section>
  );
}

/** Outline icons (24×24, as NavIcon): a socket for a plug, a breaker for a circuit. */
const METER_ICON: Record<'circuit' | 'appliance', string[]> = {
  // Wall socket: the square plate, the round recess and its two holes
  appliance: [
    'M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z',
    'M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12z',
    'M9.5 12h.01M14.5 12h.01',
  ],
  // Breaker: a case with its lever up
  circuit: ['M7 3h10v18H7z', 'M10 7h4v6h-4z', 'M12 7V5M12 17v1'],
};

function MeterIcon({ role }: { role: Meter['role'] }) {
  const paths = METER_ICON[role === 'circuit' ? 'circuit' : 'appliance'];
  return (
    <svg
      className="meter-icon"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/**
 * A plug's relay: its state, "A desligar…" until the plug applied the order,
 * and the button (docs/shelly.md, "Ligar e desligar"). Only for scripts that
 * say their relay's state (plug-0.2.0). Switching off an appliance that must
 * not be interrupted asks first, while it draws power (askBeforeOff).
 */
function PlugSwitch({
  device,
  order,
}: {
  device: Device | undefined;
  order: (id: string, on: boolean) => Promise<{ ok: boolean }>;
}) {
  const texts = t.now.plugs;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!device || device.relayOn === null) return null;
  const pending = pendingOrder(device);
  const on = pending ? pending.on : device.relayOn;
  const shed =
    !pending && !device.relayOn && device.command?.source === 'auto' && !device.command.on
      ? device.command.createdAt
      : null;

  async function toggle(target: Device) {
    if (on && askBeforeOff(target)) {
      const power = formatPower(target.lastPowerW ?? 0);
      if (!window.confirm(texts.keepOnConfirm(target.name, target.keepOnNote, power))) return;
    }
    setBusy(true);
    setFailed(false);
    const outcome = await order(target.id, !on);
    setBusy(false);
    if (!outcome.ok) setFailed(true);
  }

  return (
    <span className="plug-switch">
      <span className={pending || !on ? 'hint plug-state' : 'plug-on plug-state'}>
        {pending
          ? pending.on
            ? texts.turningOn
            : texts.turningOff
          : on
            ? texts.on
            : shed !== null
              ? texts.shedAt(formatLisbonTime(shed))
              : texts.off}
        {pending && <InfoTip text={texts.pendingNote} inline />}
      </span>
      <button
        type="button"
        className="secondary"
        disabled={busy || pending !== null}
        aria-label={on ? texts.turnOffLabel(device.name) : texts.turnOnLabel(device.name)}
        onClick={() => void toggle(device)}
      >
        {on ? texts.turnOff : texts.turnOn}
      </button>
      {failed && <span className="error">{texts.switchFailed}</span>}
    </span>
  );
}

/**
 * Another appliance on a plug, as the server found it (src/domain/plug-appliance.ts):
 * "Sim, mudei" opens the plug's settings, "Não" forgets it until the next use.
 */
function PlugOther({
  device,
  dismiss,
}: {
  device: Device | undefined;
  dismiss: (id: string) => Promise<{ ok: boolean }>;
}) {
  const texts = t.now.plugs;
  const [busy, setBusy] = useState(false);
  if (!device?.other || !device.applianceLabels) return null;
  const { since, powerW } = device.other;
  return (
    <div className="plug-other" role="status">
      <p className="error">
        {texts.other(
          formatLisbonTime(since),
          formatPower(powerW),
          device.applianceLabels.join(', '),
        )}
      </p>
      <div className="button-row">
        <Link className="secondary button-link" to="/definicoes#dispositivos">
          {texts.otherChanged}
        </Link>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void dismiss(device.id).finally(() => setBusy(false));
          }}
        >
          {texts.otherDismiss}
        </button>
      </div>
    </div>
  );
}

/**
 * The plugs and circuits (src/domain/device-role.ts): each one's last minute
 * and today, priced as an appliance (appliance-cost.ts) against the house's
 * day, or on its own when no Shelly measures the house.
 */
function PlugsCard({
  householdId,
  plugs,
  house,
  now,
  tariff,
}: {
  householdId: string;
  plugs: readonly Meter[];
  /** The house's quarter hours today, from its Shelly; null without one. */
  house: Meter['today']['quarters'] | null;
  now: number;
  tariff: Tariff | null | undefined;
}) {
  const texts = t.now.plugs;
  const switches = usePlugSwitches();
  const plugLabels = usePlugLabels(now);
  const known = useAppliances(householdId);
  const register = useEquipment(householdId);
  // The equipment the user registered (Os teus equipamentos), to pick from.
  const equipment = useMemo(
    () =>
      register.kind === 'ready'
        ? register.items.map((item) => item.name).sort((a, b) => a.localeCompare(b, 'pt'))
        : [],
    [register],
  );
  const devices = useMemo(() => [...switches.devices.values()], [switches.devices]);
  // The names to offer: the appliances the app knows and what was said today.
  const names = useMemo(() => {
    const all = [
      ...(known.kind === 'ready' ? known.appliances.map((item) => item.label) : []),
      ...plugLabels.labels.map((item) => item.label),
      ...equipment,
    ];
    return [...new Set(all)].sort((a, b) => a.localeCompare(b, 'pt'));
  }, [known, plugLabels.labels, equipment]);
  return (
    <section className="card plugs">
      <h2>{texts.title}</h2>
      <p className="hint">{texts.intro}</p>
      <ul className="plug-list">
        {plugs.map((plug) => {
          const silentFor = plug.lastSeenAt === null ? null : now - plug.lastSeenAt;
          const { latest, today } = plug;
          const cost = tariff
            ? applianceCostCents(today.quarters, house ?? today.quarters, tariff)
            : null;
          return (
            <li key={`${plug.deviceId}:${plug.channel}`}>
              <strong className="plug-name">
                <MeterIcon role={plug.role} />
                {plug.deviceName}
              </strong>
              {plug.lastSeenAt === null ? (
                <span className="error">{t.now.neverSeen}</span>
              ) : silentFor !== null && silentFor > PLUG_STALE_SECONDS ? (
                <span className="error">{t.now.stale(Math.floor(silentFor / 60))}</span>
              ) : (
                <span>
                  {latest ? formatPower(latest.powerAvgW) : t.now.nothing}{' '}
                  <span className="hint">{texts.power}</span>
                </span>
              )}
              <span className="has-info">
                {formatKwh(today.energyWh, 2)}
                {cost !== null && ` · ${formatCents(cost)}`}{' '}
                <span className="hint">{texts.today}</span>
                {cost !== null && <InfoTip text={texts.costNote} inline />}
              </span>
              <PlugSwitch device={switches.devices.get(plug.deviceId)} order={switches.order} />
              <PlugOther device={switches.devices.get(plug.deviceId)} dismiss={switches.dismiss} />
              {plug.role === 'appliance' && (
                <PlugToday
                  householdId={householdId}
                  device={switches.devices.get(plug.deviceId)}
                  devices={devices}
                  labels={plugLabels.labels}
                  names={names}
                  equipment={equipment}
                  energyWh={today.energyWh}
                  now={now}
                  house={house}
                  tariff={tariff}
                  onChanged={plugLabels.reload}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function DatabaseWarning({ database }: { database: Now['database'] }) {
  if (database.sizeBytes === null) return null;
  if (database.sizeBytes < database.limitBytes * WARN_DATABASE_SHARE) return null;
  const mb = (bytes: number) => Math.round(bytes / 1_000_000);
  return (
    <p className="notice-box" role="alert">
      {t.now.databaseNear(mb(database.sizeBytes), mb(database.limitBytes))}
    </p>
  );
}

function useNow(): Now | null | 'unavailable' {
  const { signOut } = useSession();
  const [now, setNow] = useState<Now | null | 'unavailable'>(null);

  const apply = useCallback(
    (outcome: Awaited<ReturnType<typeof fetchNow>>) => {
      if (outcome.ok) setNow(outcome.now);
      else if (outcome.reason === 'unauthenticated') signOut();
      else setNow((previous) => (previous === null ? 'unavailable' : previous));
    },
    [signOut],
  );

  useEffect(() => {
    const load = () => void fetchNow().then(apply);
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [apply]);

  return now;
}

export function Home() {
  const { me } = useSession();
  const now = useNow();
  const energy = useHouseholdEnergy();
  // Null when they cannot be read (the cost is then hidden); undefined while loading.
  const tariffs = energy.tariffs ?? (energy.tariffsFailed ? null : undefined);
  const nowTs = now !== null && now !== 'unavailable' ? now.now : null;
  // The house's quarters: a usual day only means something for the house's only meter.
  const typical = useMemo(
    () => (energy.quarters && nowTs !== null ? typicalSoFar(energy.quarters, nowTs) : null),
    [energy.quarters, nowTs],
  );

  // Not shown when the tariffs could not be read; "set one up" when there is none.
  const todayTariff =
    tariffs === undefined || tariffs === null || nowTs === null
      ? undefined
      : tariffOn(tariffs, lisbonDate(nowTs));
  const current = now !== null && now !== 'unavailable' ? now : null;
  // The house's meters make the house's cards; plugs and circuits have their own.
  const houseMeters = current?.meters.filter((meter) => meter.role === 'house') ?? [];
  const plugs = current?.meters.filter((meter) => meter.role !== 'house') ?? [];
  const several = houseMeters.length > 1;

  return (
    <>
      {/* Shown in the top bar, under the app's name: here only for screen readers. */}
      <h1 className="visually-hidden">{me.householdName}</h1>

      <div className="home-columns">
        <div className="home-column home-meters">
          {now === null && <p className="hint">{t.loading}</p>}
          {now === 'unavailable' && <p className="error">{t.errors.unavailable}</p>}
          {now !== null && now !== 'unavailable' && (
            <>
              {houseMeters.length === 0 ? (
                <EredesHomeCard energy={energy} />
              ) : (
                houseMeters.map((meter) => (
                  <MeterCard
                    key={`${meter.deviceId}:${meter.channel}`}
                    meter={meter}
                    now={now.now}
                    only={houseMeters.length === 1}
                    typical={houseMeters.length === 1 ? typical : null}
                    tariff={todayTariff}
                  />
                ))
              )}
              {plugs.length > 0 && (
                <PlugsCard
                  householdId={me.householdId}
                  plugs={plugs}
                  house={houseMeters.length === 1 ? houseMeters[0]!.today.quarters : null}
                  now={now.now}
                  tariff={todayTariff}
                />
              )}
            </>
          )}

          <AnomalyCard energy={energy} />
        </div>
        <div className={several ? 'home-column home-boxes several' : 'home-column home-boxes'}>
          {now !== null && now !== 'unavailable' && (
            <>
              <DatabaseWarning database={now.database} />
            </>
          )}
          <BackupReminder />
          <HomeNotices energy={energy} />
          <HomeActions energy={energy} />
          <div className="action-group">
            <BillForecastCard energy={energy} />
            {houseMeters.length === 1 && (
              <TodayBoxes meter={houseMeters[0]!} tariff={todayTariff} />
            )}
          </div>
        </div>
      </div>
      {/* Every amount in euros here (actions, forecast, today's cost) includes VAT. Below both
          columns, so that their last cards end level. */}
      {todayTariff && <p className="hint home-vat">{t.home.vatNote}</p>}
    </>
  );
}
