// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * "Consumo": what the Shelly's per-second values show on a day (Phase 8.1):
 * the power steps (src/nilm/events.ts) and the on/off cycles they pair into
 * (src/nilm/cycles.ts), grouped by power, and the appliances they are
 * (src/nilm/appliances.ts), the dearest first, each with what it cost that
 * day: a group without a name has "Dar nome", a named one "Mudar o nome" (and
 * "Esquecer este aparelho"). Only with a Shelly, for the last days.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { HowItWorks } from '../components/HowItWorks';
import { InfoTip } from '../components/InfoTip';
import { t } from '../i18n/pt-PT';
import { addDays } from '../domain/consumption';
import {
  formatDuration,
  formatLisbonTime,
  formatLocalDate,
  lisbonToday,
  startOfLisbonDay,
  type LocalDate,
} from '../lib/time';
import { formatKwh, formatPower } from '../lib/units';
import {
  confusable,
  describeGroup,
  fitsAppliance,
  groupAppliance,
  nameAppliance,
  separateDurations,
  type ApplianceDescriptor,
} from '../nilm/appliances';
import { tariffOn, type TariffInput } from '../domain/tariff';
import { GROUP_ORDERS, parseGroupOrder, sortGroups, type GroupOrder } from '../nilm/group-order';
import { formatCents } from '../lib/money';
import {
  analyseDay,
  fridgeCostCents,
  groupCostCents,
  nameDay,
  type DayAnalysis,
} from '../nilm/day';
import type { Fridge } from '../nilm/fridge';
import { decodeSecondsRecords } from '../nilm/series';
import { buildGroup, splitByAppliance, type CycleGroup } from '../nilm/summary';
import { alsoFits, classify, type Appliance } from '../nilm/appliances';
import { groupLoadKind } from '../nilm/load-kind';
import { addAppliance, forgetAppliance, narrowAppliance, useAppliances } from './appliances-store';
import { nameKey } from '../domain/equipment';
import { suggestEquipment } from '../domain/equipment-suggest';
import { programmeUses } from '../domain/equipment-programmes';
import { programmeText } from './programme-text';
import { useEquipment } from './equipment-store';
import type { HouseholdEnergy } from './household-energy';
import { loadDaySeconds } from './seconds-cache';
import {
  checkDay,
  closeByTraces,
  type CycleCheck,
  mostlyOnPlug,
  assignedPlugs,
  plugOwners,
  plugUsePeaks,
  renameByPlugs,
  withPlugged,
  tallyCycles,
  type DayCheck,
  type PlugTally,
  type PlugTrace,
} from '../nilm/plug-check';
import { loadPlugTraces, plugMeters } from './plug-traces';
import { learnFromPlugs } from './plug-learning';
import { fetchPlugLabels } from './api';
import { nameByPlugLabels, plugLessons } from '../nilm/plug-lessons';
import { isOwnPower, splitSmall } from '../nilm/small';
import type { PlugLabel } from '../domain/plug-labels';
import { failureText, useSession } from './session';

const texts = t.dayEvents;

const sameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase('pt') === b.trim().toLocaleLowerCase('pt');
/** As far back as the per-second values are usually kept (and the cache keeps). */
const DAYS = 7;

type Loaded = { day: LocalDate; records: ArrayBuffer } | { day: LocalDate; error: true };

/** A day's cost; under a cent (it rounds to 0) as "< 0,01 €" rather than "0,00 €". */
function formatDayCost(cents: number): string {
  return cents === 0 ? texts.underACentAmount : formatCents(cents);
}

function groupPower(group: CycleGroup): string {
  return group.statesW.length > 1
    ? group.statesW.map((watts) => formatPower(watts)).join(' → ')
    : group.pulsing
      ? texts.pulsing(formatPower(group.powerW))
      : group.heats !== null
        ? texts.programme(formatPower(group.powerW), group.heats)
        : formatPower(group.powerW);
}

/** The fridge known by its pauses: too small for the groups below, and only ever an estimate. */
function FridgeLine({
  fridge,
  analysis,
  tariff,
}: {
  fridge: Fridge;
  analysis: DayAnalysis;
  tariff: TariffInput | null;
}) {
  const costCents = tariff ? fridgeCostCents(fridge, analysis, tariff) : null;
  return (
    <p className="hint">
      {fridge.onPct === null || fridge.energyWh === null
        ? texts.fridgeUnmeasured(fridge.pauses.length, formatPower(fridge.powerW))
        : texts.fridge(
            fridge.pauses.length,
            formatPower(fridge.powerW),
            fridge.onPct,
            formatKwh(fridge.energyWh, 2),
            costCents === null ? null : formatDayCost(costCents),
          )}
    </p>
  );
}

/**
 * What a plug said of some cycles: "✓ Confirmado pela tomada Cozinha…", and
 * how far the app's power is from the plug's when that is more than 10 %.
 */
function PlugLine({ tally, by }: { tally: PlugTally; by: string }) {
  if (!mostlyOnPlug(tally)) {
    return <p className="hint plug-check">{texts.plugMixed(by, tally.confirmed, tally.judged)}</p>;
  }
  const differs =
    tally.plugW > 0 ? Math.round((Math.abs(tally.appW - tally.plugW) * 100) / tally.plugW) : 0;
  return (
    <>
      <p className="hint plug-check">
        {texts.plugConfirmed(by, tally.confirmed, tally.judged, formatPower(tally.plugW))}
      </p>
      {differs > 10 && (
        <p className="hint">{texts.plugDiffers(formatPower(tally.appW), differs)}</p>
      )}
    </>
  );
}

/** Other appliances the house's meter cannot tell this one from (alsoFits). */
function AlsoFits({ others }: { others: readonly string[] }) {
  if (others.length === 0) return null;
  return <p className="hint">{texts.alsoFits(others.join(' ou '))}</p>;
}

/** " · ✓ Cozinha" after a cycle a plug saw start. */
function CycleCheckNote({ check }: { check: CycleCheck | undefined }) {
  if (check?.kind !== 'confirmed') return null;
  return <span className="plug-check">{` · ${texts.plugCycle(check.name)}`}</span>;
}

/** " · ✓ 3 de 4 confirmadas pela tomada Cozinha", after a named appliance's day. */
function NamedPlugNote({
  tally,
  by,
}: {
  tally: PlugTally | undefined;
  by: (tally: PlugTally) => string;
}) {
  if (!tally) return null;
  return (
    <span className="hint plug-check">
      {' · '}
      {(mostlyOnPlug(tally) ? texts.namedConfirmed : texts.namedMixed)(
        by(tally),
        tally.confirmed,
        tally.judged,
      )}
    </span>
  );
}

/**
 * "Dar nome" in "Pequenos consumos": one line, the power chosen from those
 * seen (a group each: "33 W", "33 W aos pulsos"), then the group's form.
 */
function SmallNaming({
  groups,
  naming,
  onName,
}: {
  groups: readonly CycleGroup[];
  naming: number | null;
  onName: (first: number | null) => void;
}) {
  const id = useId();
  const firstOf = (group: CycleGroup) => group.cycles[0]!.start;
  // The most seen first.
  const [picked, setPicked] = useState<number>(() =>
    firstOf([...groups].sort((a, b) => b.count - a.count)[0]!),
  );
  const open = groups.find((group) => firstOf(group) === naming);
  if (open) return <NameGroup group={open} current={null} onDone={() => onName(null)} />;
  const chosen = groups.find((group) => firstOf(group) === picked) ?? groups[0]!;
  return (
    <div className="small-name">
      {groups.length > 1 && (
        <label htmlFor={id}>
          {texts.smallWhich}
          <select
            id={id}
            value={firstOf(chosen)}
            onChange={(event) => setPicked(Number(event.target.value))}
          >
            {groups.map((group) => (
              <option key={firstOf(group)} value={firstOf(group)}>
                {texts.smallOption(groupPower(group), group.count)}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        className="secondary group-name"
        onClick={() => onName(firstOf(chosen))}
      >
        {groups.length > 1 ? texts.nameIt : texts.smallNameIt(groupPower(chosen), chosen.count)}
      </button>
    </div>
  );
}

/** Below this, groups sit near the detector's floor (MIN_STEP_W) and the house's own noise. */
const RELIABLE_W = 60;

const ORDER_KEY = 'wattometro.dayEvents.order';

/** The order last chosen on this browser. */
function loadOrder(): GroupOrder {
  try {
    return parseGroupOrder(localStorage.getItem(ORDER_KEY));
  } catch {
    return parseGroupOrder(null);
  }
}

function saveOrder(order: GroupOrder): void {
  try {
    localStorage.setItem(ORDER_KEY, order);
  } catch {
    // Not kept on this device; the order still applies while the page is open.
  }
}

/**
 * "Dar nome": names a group; the name then applies to every cycle that fits, on
 * any day. On a group already named (`current`), corrects it: the new name gets
 * this group's descriptor, and each cycle goes to the closest appliance.
 * With more than one cycle, only the ones ticked are this appliance: the
 * descriptor is theirs (the durations they span, cut short of the others),
 * and the others stay apart when their durations differ; when they do not, it
 * says so. On a named group, the same name with cycles left out narrows the
 * appliance's durations the same way.
 */
function NameGroup({
  group,
  current,
  onDone,
}: {
  group: CycleGroup;
  current: Appliance | null;
  onDone: () => void;
}) {
  const { me, signOut } = useSession();
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[] | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<number>>(
    () => new Set(group.cycles.map((cycle) => cycle.start)),
  );
  const register = useEquipment(me.householdId);
  const known = useAppliances(me.householdId);
  const listId = useId();
  const powerW230 = describeGroup(group).powerW;
  const suggestions = suggestEquipment(powerW230, register.kind === 'ready' ? register.items : []);
  const typed = suggestions.find(({ item }) => nameKey(item.name) === nameKey(label));

  async function save() {
    setBusy(true);
    const picked = group.cycles.filter((cycle) => chosen.has(cycle.start));
    const left = group.cycles.filter((cycle) => !chosen.has(cycle.start));
    const chosenS = picked.map((cycle) => cycle.durationS);
    const leftS = left.map((cycle) => cycle.durationS);
    const whole = describeGroup(picked.length === group.count ? group : buildGroup(picked));
    const range = separateDurations(
      { minS: whole.minDurationS ?? 1, maxS: whole.maxDurationS ?? 1 },
      chosenS,
      leftS,
    );
    const descriptor = { ...whole, minDurationS: range.minS, maxDurationS: range.maxS };
    const correcting = current !== null && !sameName(current.label, label);
    // The same name with cycles left out: the appliance's own range, cut short of them.
    const narrowing = current !== null && !correcting && left.length > 0 ? current : null;
    const narrowed = narrowing
      ? separateDurations(
          narrowing.minDurationS !== null && narrowing.maxDurationS !== null
            ? { minS: narrowing.minDurationS, maxS: narrowing.maxDurationS }
            : range,
          chosenS,
          leftS,
        )
      : null;
    // What will be stored: another programme widens an appliance of the same name.
    const plan =
      correcting || narrowing
        ? null
        : nameAppliance(label.trim(), descriptor, known.kind === 'ready' ? known.appliances : []);
    const stored: ApplianceDescriptor =
      narrowing && narrowed
        ? { ...narrowing, minDurationS: narrowed.minS, maxDurationS: narrowed.maxS }
        : plan?.kind === 'widen'
          ? {
              ...plan.appliance,
              minDurationS: plan.durations.minS,
              maxDurationS: plan.durations.maxS,
            }
          : descriptor;
    const outcome =
      narrowing && narrowed
        ? await narrowAppliance(narrowing.id, narrowed)
        : await addAppliance(label.trim(), descriptor, { separate: correcting });
    setBusy(false);
    if (outcome.ok) {
      const notes: string[] = [];
      const leftFit = left.filter((cycle) => fitsAppliance(cycle, stored)).length;
      if (leftFit > 0) notes.push(texts.leftOutFit(leftFit, label.trim()));
      if (current && correcting && confusable(current, descriptor)) {
        notes.push(texts.confusable(label.trim(), current.label));
      }
      return notes.length > 0 ? setWarnings(notes) : onDone();
    }
    const text = failureText(outcome, texts.tooMany);
    if (text === null) return signOut();
    setError(text);
  }

  async function forget() {
    if (!current) return;
    setBusy(true);
    const outcome = await forgetAppliance(current.id);
    setBusy(false);
    if (outcome.ok) return onDone();
    const text = failureText(outcome, t.knownAppliances.failed);
    if (text === null) return signOut();
    setError(text);
  }

  if (warnings) {
    return (
      <div className="name-group">
        {warnings.map((warning) => (
          <p key={warning} className="warning">
            {warning}
          </p>
        ))}
        <div className="actions">
          <button type="button" className="secondary" onClick={onDone}>
            {texts.close}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      className="name-group"
      onSubmit={(event) => {
        event.preventDefault();
        if (label.trim() !== '' && chosen.size > 0) void save();
      }}
    >
      {suggestions.length > 0 && (
        <label>
          {texts.pickEquipment}
          <select
            value={typed ? typed.item.name : ''}
            onChange={(event) => {
              if (event.target.value !== '') setLabel(event.target.value);
            }}
          >
            <option value="">{texts.pickEquipmentNone}</option>
            {suggestions.map(({ item }) => (
              <option key={item.id} value={item.name}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        {current
          ? texts.notThisLabel(current.label, groupPower(group))
          : texts.whatIsItLabel(groupPower(group))}
        <input
          value={label}
          maxLength={60}
          autoFocus
          placeholder={t.calibrate.appliancePlaceholder}
          list={suggestions.length > 0 ? listId : undefined}
          onChange={(event) => setLabel(event.target.value)}
        />
      </label>
      {suggestions.length > 0 && (
        <>
          <datalist id={listId}>
            {suggestions.map(({ item }) => (
              <option key={item.id} value={item.name} />
            ))}
          </datalist>
          <p className="hint">{texts.fromRegister}</p>
        </>
      )}
      {typed && !typed.fits && typed.item.ratedPowerW !== null && (
        <p className="warning">
          {texts.plateWarning(
            typed.item.name,
            formatPower(typed.item.ratedPowerW),
            formatPower(powerW230),
          )}
        </p>
      )}
      {group.count > 1 && (
        <fieldset className="name-cycles">
          <legend>{texts.whichTimes}</legend>
          <p className="hint">{texts.whichTimesHint}</p>
          {group.cycles.map((cycle) => (
            <label key={cycle.start} className="checkbox">
              <input
                type="checkbox"
                checked={chosen.has(cycle.start)}
                onChange={(event) => {
                  const next = new Set(chosen);
                  if (event.target.checked) next.add(cycle.start);
                  else next.delete(cycle.start);
                  setChosen(next);
                }}
              />
              <span>
                {texts.once(formatLisbonTime(cycle.start), formatDuration(cycle.durationS))}
                {` · ${formatKwh(cycle.energyWh, 2)}`}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={busy || label.trim() === '' || chosen.size === 0}
        >
          {texts.name}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onDone}>
          {texts.cancel}
        </button>
      </div>
      {current && isOwnPower(group, current) && (
        <div className="forget-appliance">
          <p className="hint">{texts.forgetHint}</p>
          <button
            type="button"
            className="secondary danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm(texts.confirmUnname(current.label, groupPower(group)))) {
                void forget();
              }
            }}
          >
            {texts.forget}
          </button>
        </div>
      )}
    </form>
  );
}

export function DayEvents({ energy }: { energy: HouseholdEnergy }) {
  const { me } = useSession();
  const meter = energy.houseShelly;
  const [today] = useState(lisbonToday);
  const days = useMemo(() => {
    const list: LocalDate[] = [];
    for (let back = 0; back < DAYS; back++) {
      const day = addDays(today, -back);
      if (energy.shellyFrom && day < energy.shellyFrom) break;
      list.push(day);
    }
    return list;
  }, [today, energy.shellyFrom]);
  // Today by default: what just happened is what one comes to look at.
  const [day, setDay] = useState<LocalDate>(() => days[0] ?? today);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const known = useAppliances(me.householdId);
  // The group being named: its first cycle's start.
  const [naming, setNaming] = useState<number | null>(null);
  const [order, setOrder] = useState<GroupOrder>(loadOrder);
  // The plugs and circuits that can confirm the cycles (src/nilm/plug-check.ts).
  const plugKey = plugMeters(energy.meters, energy.devices).join(',');
  const [traces, setTraces] = useState<{ day: LocalDate; traces: PlugTrace[] } | null>(null);

  function chooseOrder(next: GroupOrder) {
    setOrder(next);
    saveOrder(next);
  }

  useEffect(() => {
    if (!meter) return;
    let current = true;
    void loadDaySeconds(me.householdId, meter, day).then((outcome) => {
      if (!current) return;
      setLoaded(outcome.ok ? { day, records: outcome.records } : { day, error: true });
    });
    return () => {
      current = false;
    };
  }, [me.householdId, meter, day]);

  const result = useMemo(() => {
    if (!loaded || 'error' in loaded) return null;
    return analyseDay(decodeSecondsRecords(loaded.records), loaded.day);
  }, [loaded]);

  const devices = energy.devices;
  useEffect(() => {
    if (!meter || plugKey === '') return;
    let current = true;
    void loadPlugTraces(me.householdId, plugKey.split(','), devices, day).then((list) => {
      if (current) setTraces({ day, traces: list });
    });
    return () => {
      current = false;
    };
  }, [me.householdId, meter, plugKey, devices, day]);

  // What was said on the plugs that day (src/domain/plug-labels.ts).
  const [plugLabels, setPlugLabels] = useState<{ day: LocalDate; labels: PlugLabel[] } | null>(
    null,
  );
  useEffect(() => {
    if (plugKey === '') return;
    let current = true;
    void fetchPlugLabels(startOfLisbonDay(day), startOfLisbonDay(addDays(day, 1))).then(
      (outcome) => {
        if (current && outcome.ok) setPlugLabels({ day, labels: outcome.labels });
      },
    );
    return () => {
      current = false;
    };
  }, [plugKey, day]);

  // What was said plugged in, ended with its use on the plug (plug-labels.ts, closePlugged).
  const said = useMemo<PlugLabel[] | null>(
    () =>
      plugLabels && traces && plugLabels.day === traces.day
        ? closeByTraces(plugLabels.labels, traces.traces)
        : null,
    [plugLabels, traces],
  );

  const check = useMemo<DayCheck | null>(
    () =>
      result && traces && traces.day === result.day && traces.traces.length > 0
        ? checkDay(result.cycles, traces.traces)
        : null,
    [result, traces],
  );
  /** "pela tomada Cozinha" or "pelo circuito Cozinha", by the device's role. */
  const plugBy = (tally: Pick<PlugTally, 'meter' | 'name'>) =>
    texts.plugBy(
      tally.name,
      devices.find((device) => tally.meter.startsWith(`${device.id}:`))?.role === 'circuit',
    );

  const appliances = known.kind === 'ready' ? known.appliances : null;
  const equipment = useEquipment(me.householdId);
  const register = equipment.kind === 'ready' ? equipment.items : [];
  const tariff = loaded && energy.tariffs ? tariffOn(energy.tariffs, loaded.day) : null;
  const named = useMemo(() => {
    if (!result || !appliances) return null;
    if (!check) return nameDay(result, appliances, tariff);
    // The plugs as the truth: what they saw takes the name of what is on them.
    const day = {
      cycles: result.cycles,
      names: classify(result.cycles, appliances),
      byCycle: check.byCycle,
    };
    // What the user said was on the plugs wins (plug-lessons.ts).
    return nameDay(
      result,
      appliances,
      tariff,
      nameByPlugLabels(
        day,
        renameByPlugs(
          day,
          withPlugged(plugOwners([day]), devices),
          appliances,
          assignedPlugs(devices, plugLabels?.day === result.day ? (said ?? []) : []),
        ),
        plugLabels?.day === result.day ? (said ?? []) : [],
        appliances,
      ),
    );
  }, [result, appliances, tariff, check, devices, plugLabels, said]);

  // The cycles the plugs saw under a name teach that appliance.
  useEffect(() => {
    if (!result || !appliances || !check || !said || plugLabels?.day !== result.day) return;
    learnFromPlugs(
      plugLessons(
        [{ cycles: result.cycles, byCycle: check.byCycle }],
        said,
        appliances,
        plugUsePeaks(traces?.traces ?? []),
      ),
    );
  }, [result, appliances, check, plugLabels, said, traces]);

  // Each named appliance's cycles, as the plugs saw them.
  const namedTallies = useMemo(() => {
    const tallies = new Map<string, PlugTally>();
    if (!check || !result || !named) return tallies;
    for (const total of named.totals) {
      const id = total.appliance.id;
      const own = result.cycles.filter((cycle) => named.byCycle.get(cycle.start)?.id === id);
      const tally = tallyCycles(own, check.byCycle);
      if (tally) tallies.set(id, tally);
    }
    return tallies;
  }, [check, result, named]);

  const groups = useMemo(() => {
    if (!result) return [];
    // Two appliances of the same power (told apart by their durations): a line each.
    const split = named ? splitByAppliance(result.groups, named.byCycle) : result.groups;
    return sortGroups(
      split.map((group) => ({
        group,
        costCents: tariff ? groupCostCents(group, result, tariff) : null,
      })),
      order,
    );
  }, [result, named, tariff, order]);

  // The small unnamed groups in one card (src/nilm/small.ts).
  const split = useMemo(
    () =>
      splitSmall(
        groups,
        // A piece of a bigger appliance stays with the small ones (isOwnPower).
        (group) => named !== null && isOwnPower(group, groupAppliance(group, named.byCycle)),
      ),
    [groups, named],
  );
  const small = split.small;
  const smallCostCents =
    small && tariff && result
      ? groupCostCents({ energyWh: small.energyWh, cycles: small.cycles }, result, tariff)
      : null;

  if (!meter || days.length === 0) return null;
  const pending = !loaded || loaded.day !== day;

  return (
    <section className="card form" id="ao-segundo">
      <h2>{texts.title}</h2>
      <p className="lead">{texts.intro}</p>
      <p>
        <Link to="/consumo/calibrar">{t.calibrate.open}</Link>
      </p>
      <div className="day-controls">
        <label>
          {texts.day}
          <select value={day} onChange={(event) => setDay(event.target.value)}>
            {days.map((item) => (
              <option key={item} value={item}>
                {item === today ? texts.today : formatLocalDate(item)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {texts.orderBy}
          <select
            value={order}
            onChange={(event) => chooseOrder(parseGroupOrder(event.target.value))}
          >
            {GROUP_ORDERS.map((item) => (
              <option key={item} value={item}>
                {texts.orders[item]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {pending && <p className="hint">{t.loading}</p>}
      {!pending && loaded && 'error' in loaded && <p className="error">{texts.error}</p>}
      {!pending && result && result.minutes === 0 && <p>{texts.none}</p>}
      {!pending && result && result.minutes > 0 && (
        <>
          <p>{texts.summary(result.minutes, result.events.length, result.cycles.length)}</p>
          {result.fridge && <FridgeLine fridge={result.fridge} analysis={result} tariff={tariff} />}
          {named && named.totals.length > 0 && (
            <div className="named-appliances">
              <h3>{texts.named}</h3>
              <ul>
                {named.totals.map((total) => (
                  <li key={total.appliance.id}>
                    <strong>{total.appliance.label}</strong>
                    <span>
                      {texts.namedRow(
                        total.cycles,
                        formatKwh(total.energyWh, 2),
                        total.costCents === null ? null : formatDayCost(total.costCents),
                      )}
                      <NamedPlugNote tally={namedTallies.get(total.appliance.id)} by={plugBy} />
                    </span>
                  </li>
                ))}
              </ul>
              {named.explainedPct !== null && (
                <p className="hint">
                  {texts.explained(named.explainedPct, formatKwh(result.energyWh, 2))}
                </p>
              )}
              {tariff ? (
                <p className="hint">{texts.costNote}</p>
              ) : (
                energy.tariffs !== null && (
                  <p className="hint">
                    <Link to="/tarifarios">{texts.noTariff}</Link>
                  </p>
                )
              )}
            </div>
          )}
          {groups.length > 0 && (
            <ol className="offers appliance-groups">
              {split.rest.map(({ group, costCents }) => {
                const first = group.cycles[0]!.start;
                const appliance = named ? groupAppliance(group, named.byCycle) : null;
                const kind = groupLoadKind(group);
                // Its equipment's manual: the likely programme of each whole programme.
                const manual = appliance
                  ? register.find((item) => nameKey(item.name) === nameKey(appliance.label))
                      ?.programmes
                  : undefined;
                const uses = manual && manual.length > 0 ? programmeUses(group.cycles, manual) : [];
                const tally = check ? tallyCycles(group.cycles, check.byCycle) : null;
                const when =
                  group.count === 1
                    ? texts.once(formatLisbonTime(first), formatDuration(group.durationS))
                    : texts.times(group.count, formatDuration(group.durationS));
                return (
                  // By its first cycle only: naming splits a group, and the part with that cycle keeps the form.
                  <li key={first} className="offer">
                    <div className="offer-head">
                      <div>
                        <strong>{appliance ? appliance.label : groupPower(group)}</strong>
                        <span className="hint">
                          {[
                            appliance && groupPower(group),
                            kind && texts.loadKinds[kind],
                            Math.abs(group.powerW) < RELIABLE_W && texts.unreliable,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </div>
                      <p className="compare-amount has-info">
                        {costCents === null
                          ? formatKwh(group.energyWh, 2)
                          : formatDayCost(costCents)}
                        <span>{texts.inTheDay}</span>
                        {costCents === 0 && (
                          <InfoTip text={texts.underACent(formatKwh(group.energyWh, 2))} inline />
                        )}
                      </p>
                    </div>
                    <p className="offer-price-line">
                      {when}
                      {costCents !== null && ` · ${formatKwh(group.energyWh, 2)}`}
                      {appliance &&
                        appliance.minDurationS !== null &&
                        appliance.maxDurationS !== null &&
                        ` · ${texts.range(
                          formatDuration(appliance.minDurationS),
                          formatDuration(appliance.maxDurationS),
                        )}`}
                    </p>
                    {tally && <PlugLine tally={tally} by={plugBy(tally)} />}
                    {appliance && appliances && !(tally && tally.confirmed > 0) && (
                      <AlsoFits others={alsoFits(group.cycles[0]!, appliance, appliances)} />
                    )}
                    {uses.map((use) => (
                      <p key={use.start} className="hint programme-line">
                        {group.count > 1 && `${formatLisbonTime(use.start)}: `}
                        {programmeText(use)}
                      </p>
                    ))}
                    {group.count > 1 && (
                      <details className="adjust group-cycles">
                        <summary>{texts.showEach(group.count)}</summary>
                        <ol>
                          {group.cycles.map((cycle) => (
                            <li key={cycle.start}>
                              {texts.once(
                                formatLisbonTime(cycle.start),
                                formatDuration(cycle.durationS),
                              )}
                              {` · ${formatKwh(cycle.energyWh, 2)}`}
                              <CycleCheckNote check={check?.byCycle.get(cycle.start)} />
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}
                    {named && naming !== first && (
                      <button
                        type="button"
                        className="secondary group-name"
                        onClick={() => setNaming(first)}
                      >
                        {appliance ? texts.rename : texts.nameIt}
                      </button>
                    )}
                    {naming === first && (
                      <NameGroup group={group} current={appliance} onDone={() => setNaming(null)} />
                    )}
                  </li>
                );
              })}
              {small && (
                <li className="offer small-consumption">
                  <div className="offer-head">
                    <div>
                      <strong>{texts.smallTitle}</strong>
                      <span className="hint">{texts.unreliable}</span>
                    </div>
                    <p className="compare-amount has-info">
                      {smallCostCents === null
                        ? formatKwh(small.energyWh, 2)
                        : formatDayCost(smallCostCents)}
                      <span>{texts.inTheDay}</span>
                      {smallCostCents === 0 && (
                        <InfoTip text={texts.underACent(formatKwh(small.energyWh, 2))} inline />
                      )}
                    </p>
                  </div>
                  <p className="offer-price-line">
                    {texts.smallCount(small.cycles.length, small.night)}
                    {smallCostCents !== null && ` · ${formatKwh(small.energyWh, 2)}`}
                  </p>
                  <p className="hint">{texts.smallHint}</p>
                  <details className="adjust group-cycles">
                    <summary>{texts.smallShowEach(small.cycles.length)}</summary>
                    <ol>
                      {small.cycles.map((cycle) => (
                        <li key={cycle.start}>
                          {texts.smallRow(
                            formatLisbonTime(cycle.start),
                            formatDuration(cycle.durationS),
                            cycle.pulses
                              ? texts.pulsing(formatPower(cycle.powerW230))
                              : formatPower(cycle.powerW230),
                            formatKwh(cycle.energyWh, 2),
                          )}
                          {named?.byCycle.get(cycle.start) &&
                            ` · ${named.byCycle.get(cycle.start)!.label}`}
                          <CycleCheckNote check={check?.byCycle.get(cycle.start)} />
                        </li>
                      ))}
                    </ol>
                  </details>
                  {named && (
                    <SmallNaming groups={small.groups} naming={naming} onName={setNaming} />
                  )}
                </li>
              )}
            </ol>
          )}
          {check && check.missed.length > 0 && (
            <div className="plug-missed">
              <h3>{texts.plugMissedTitle}</h3>
              <ul>
                {check.missed.map((use) => (
                  <li key={`${use.meter}:${use.start}`}>
                    {texts.plugMissed(
                      use.name,
                      formatLisbonTime(use.start),
                      formatDuration(use.end - use.start),
                      formatPower(use.powerW),
                    )}
                  </li>
                ))}
              </ul>
              <p className="hint">{texts.plugMissedHint}</p>
            </div>
          )}
          <HowItWorks>
            <ul className="hint caveats">
              <li>{texts.how}</li>
              {plugKey !== '' && <li>{texts.plugHow}</li>}
              <li>{texts.limits}</li>
              <li>{texts.unreliableNote}</li>
              <li>{texts.loadKindNote}</li>
            </ul>
          </HowItWorks>
        </>
      )}
    </section>
  );
}
