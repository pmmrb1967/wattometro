// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What is on a plug and its uses today (docs/shelly.md, "O que está ligado"):
 * the user says what is plugged in now, or names a use afterwards ("O que
 * era?"). What is said names one use only (closePlugged); a use nobody named
 * takes the name of one it looks like on that plug (plug-recognise.ts), or is
 * asked about. Only for a plug for several appliances: one the user tied to
 * its appliances in Definições (applianceLabels) is named by that.
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { labelOfUse, pluggedAt, PLUGGED_WAIT_S, type PlugLabel } from '../domain/plug-labels';
import { t } from '../i18n/pt-PT';
import {
  formatDuration,
  formatLisbonTime,
  formatLocalDate,
  lisbonDate,
  startOfLisbonDay,
} from '../lib/time';
import { formatPower } from '../lib/units';
import { applianceCostCents } from '../domain/appliance-cost';
import type { Tariff } from '../domain/tariff';
import { formatCents } from '../lib/money';
import {
  closeByTraces,
  plugUses,
  quartersOfUse,
  traceUntil,
  USE_GAP_S,
  signatureOfUse,
  type PlugTrace,
  type PlugUse,
} from '../nilm/plug-check';
import { recogniseUse, type KnownUse, type Recognised } from '../nilm/plug-recognise';
import { fetchKnownUses, nameUse, setPlugged, type Device } from './api';
import { loadPlugTraces } from './plug-traces';

/**
 * A name, typed or picked: from the user's equipment (Os teus equipamentos),
 * or among the names known (appliances and what was on the plugs) as it is typed.
 */
function NameForm({
  label,
  initial,
  names,
  equipment,
  onSave,
  onCancel,
  onNothing,
}: {
  label: string;
  initial: string;
  names: readonly string[];
  /** The equipment's names, offered as a list; empty: none registered. */
  equipment: readonly string[];
  onSave: (name: string) => Promise<boolean>;
  onCancel: () => void;
  onNothing?: () => Promise<boolean>;
}) {
  const texts = t.now.plugs;
  const id = useId();
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = (action: () => Promise<boolean>) => {
    setBusy(true);
    setFailed(false);
    void action().then((ok) => {
      setBusy(false);
      if (!ok) setFailed(true);
    });
  };
  return (
    <form
      className="plug-name-form"
      onSubmit={(event) => {
        event.preventDefault();
        const name = value.trim();
        if (name) run(() => onSave(name));
      }}
    >
      <label htmlFor={id}>{label}</label>
      {equipment.length > 0 && (
        <select
          aria-label={texts.pickEquipment}
          value={equipment.includes(value) ? value : ''}
          onChange={(event) => {
            if (event.target.value) setValue(event.target.value);
          }}
        >
          <option value="">{texts.pickEquipment}</option>
          {equipment.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      )}
      <input
        id={id}
        list={`${id}-names`}
        value={value}
        maxLength={60}
        placeholder={equipment.length > 0 ? texts.orNewName : undefined}
        autoComplete="off"
        onChange={(event) => setValue(event.target.value)}
      />
      <datalist id={`${id}-names`}>
        {names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <div className="button-row">
        <button type="submit" className="primary" disabled={busy || value.trim() === ''}>
          {texts.save}
        </button>
        {onNothing && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => run(onNothing)}
          >
            {texts.nothing}
          </button>
        )}
        <button type="button" className="link-button" disabled={busy} onClick={onCancel}>
          {texts.cancel}
        </button>
      </div>
      {failed && <p className="error">{texts.saveFailed}</p>}
    </form>
  );
}

/** One use of the plug today: named, recognised, or with "O que era?". */
function UseLine({
  use,
  costCents,
  named,
  recognised,
  names,
  equipment,
  onName,
}: {
  use: PlugUse;
  /** What it cost (appliance-cost.ts); null without a tariff. */
  costCents: number | null;
  named: PlugLabel | null;
  /** What it looks like, when nobody named it (plug-recognise.ts). */
  recognised: Recognised | null;
  names: readonly string[];
  equipment: readonly string[];
  onName: (name: string) => Promise<boolean>;
}) {
  const texts = t.now.plugs;
  const [editing, setEditing] = useState(false);
  const what =
    texts.use(
      formatLisbonTime(use.start),
      formatDuration(use.end - use.start),
      formatPower(use.powerW),
    ) + (costCents === null ? '' : ` · ${formatCents(costCents)}`);
  if (editing) {
    return (
      <li>
        <NameForm
          label={texts.useLabel(what)}
          initial={named?.label ?? recognised?.label ?? ''}
          names={names}
          equipment={equipment}
          onCancel={() => setEditing(false)}
          onSave={async (name) => {
            const ok = await onName(name);
            if (ok) setEditing(false);
            return ok;
          }}
        />
      </li>
    );
  }
  const shown = named
    ? named.label
    : recognised
      ? texts.recognised(recognised.label)
      : texts.whatWasIt;
  return (
    <li>
      {what}
      {' · '}
      <button type="button" className="link-button" onClick={() => setEditing(true)}>
        {shown}
      </button>
      {!named && recognised && recognised.alsoFits.length > 0 && (
        <> · {texts.alsoFits(recognised.alsoFits.join(texts.or))}</>
      )}
    </li>
  );
}

/** The uses named by what was said, kept with how they looked: once each per page life. */
const kept = new Set<string>();

export function PlugToday({
  householdId,
  device,
  devices,
  labels,
  names,
  equipment,
  energyWh,
  now,
  house,
  tariff,
  onChanged,
}: {
  householdId: string;
  device: Device | undefined;
  devices: readonly Device[];
  /** Today's labels of every plug (usePlugLabels). */
  labels: readonly PlugLabel[];
  /** The names to offer. */
  names: readonly string[];
  /** The user's equipment's names, to pick from. */
  equipment: readonly string[];
  /** Its energy today: the uses are worked out again when it changes. */
  energyWh: number;
  now: number;
  /** The house's quarter hours today, to price each use against; null without a Shelly there. */
  house: readonly { ts: number; energyWh: number }[] | null;
  tariff: Tariff | null | undefined;
  onChanged: () => void;
}) {
  const texts = t.now.plugs;
  const [editing, setEditing] = useState(false);
  const [traces, setTraces] = useState<{ today: PlugTrace | null; all: PlugTrace[] } | null>(null);
  const [known, setKnown] = useState<KnownUse[]>([]);
  const day = lisbonDate(now);
  const dayStart = startOfLisbonDay(day);
  const deviceId = device?.id;
  const fixed = device?.applianceLabels != null;
  // Said yesterday and maybe not used yet: yesterday's uses tell (closePlugged).
  const fromYesterday = labels.some(
    (label) =>
      label.deviceId === deviceId &&
      label.kind === 'plugged' &&
      label.start < dayStart &&
      label.start >= dayStart - PLUGGED_WAIT_S,
  );

  useEffect(() => {
    if (!deviceId || fixed) return;
    let live = true;
    const meters = [`${deviceId}:0`];
    const days = fromYesterday ? [lisbonDate(dayStart - 1), day] : [day];
    void Promise.all(days.map((each) => loadPlugTraces(householdId, meters, devices, each))).then(
      (loaded) => {
        if (!live) return;
        setTraces({ today: loaded.at(-1)?.[0] ?? null, all: loaded.flat() });
      },
    );
    return () => {
      live = false;
    };
    // The devices' list changes every poll; the plug's energy says when there is more to see.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [householdId, deviceId, fixed, day, energyWh, fromYesterday]);

  // The uses named before, to know them again; again after something is named.
  useEffect(() => {
    if (!deviceId || fixed) return;
    let live = true;
    void fetchKnownUses().then((outcome) => {
      if (!live || !outcome.ok) return;
      setKnown(
        outcome.labels.flatMap((label) =>
          label.signature
            ? [{ deviceId: label.deviceId, label: label.label, signature: label.signature }]
            : [],
        ),
      );
    });
    return () => {
      live = false;
    };
  }, [deviceId, fixed, labels]);

  const trace = traces?.today ?? null;
  const closed = useMemo(
    () => (traces ? closeByTraces(labels, traces.all) : labels),
    [labels, traces],
  );
  const lines = useMemo(() => {
    if (!trace || !deviceId) return [];
    const until = traceUntil(trace);
    return plugUses(trace).map((use) => {
      const signature = signatureOfUse(trace, use);
      const named = labelOfUse(closed, deviceId, use);
      return {
        use,
        signature,
        named,
        recognised: named ? null : recogniseUse(deviceId, signature, known),
        over: until - use.end > USE_GAP_S,
      };
    });
  }, [trace, deviceId, closed, known]);

  // A use named by what was said, or named before its look was kept, is kept
  // with how it looked: the plug knows that appliance again next time.
  useEffect(() => {
    if (!deviceId) return;
    const pending = lines.filter(
      ({ named, over }) =>
        over && named !== null && (named.kind === 'plugged' || named.signature === null),
    );
    void (async () => {
      let changed = false;
      for (const { use, named, signature } of pending) {
        const key = `${deviceId}|${use.start}|${use.end}|${named?.label}`;
        if (!named || kept.has(key)) continue;
        kept.add(key);
        const outcome = await nameUse(deviceId, {
          start: use.start,
          end: use.end,
          label: named.label,
          signature,
        });
        if (outcome.ok) changed = true;
      }
      if (changed) onChanged();
    })();
  }, [deviceId, lines, onChanged]);

  if (!device || fixed) return null;
  const costOf = (use: PlugUse) => {
    if (!trace || !tariff) return null;
    const quarters = quartersOfUse(trace, use);
    return applianceCostCents(quarters, house ?? quarters, tariff);
  };
  // Agora's `now` is its last refresh: what was said since then counts already.
  const said = closed.filter((label) => label.deviceId === device.id).map((label) => label.start);
  const plugged = pluggedAt(closed, device.id, Math.max(now, ...said));
  const going = lines.at(-1);
  const current = going && !going.over ? going : null;
  let state: string | null = null;
  if (plugged) {
    state = texts.pluggedNow(
      plugged.label,
      formatLisbonTime(plugged.start),
      plugged.start < dayStart ? formatLocalDate(lisbonDate(plugged.start)) : null,
    );
  } else if (current) {
    const power = formatPower(current.use.powerW);
    state = current.recognised
      ? texts.seemsOn(current.recognised.label, power)
      : texts.unknownOn(power);
  }
  return (
    <div className="plug-today">
      {editing ? (
        <NameForm
          label={texts.pluggedLabel}
          initial={plugged?.label ?? current?.recognised?.label ?? ''}
          names={names}
          equipment={equipment}
          onCancel={() => setEditing(false)}
          onSave={async (name) => {
            const outcome = await setPlugged(device.id, name);
            if (outcome.ok) {
              setEditing(false);
              onChanged();
            }
            return outcome.ok;
          }}
          onNothing={async () => {
            const outcome = await setPlugged(device.id, null);
            if (outcome.ok) {
              setEditing(false);
              onChanged();
            }
            return outcome.ok;
          }}
        />
      ) : (
        <p>
          {state}{' '}
          <button type="button" className="link-button" onClick={() => setEditing(true)}>
            {plugged ? texts.change : texts.sayPlugged}
          </button>
        </p>
      )}
      {lines.length > 0 && (
        <>
          <p className="hint">{texts.usesTitle}</p>
          <ul className="plug-uses">
            {lines.map(({ use, named, recognised, signature }) => (
              <UseLine
                key={use.start}
                use={use}
                costCents={costOf(use)}
                named={named}
                recognised={recognised}
                names={names}
                equipment={equipment}
                onName={async (name) => {
                  const outcome = await nameUse(device.id, {
                    start: use.start,
                    end: use.end,
                    label: name,
                    signature,
                  });
                  if (outcome.ok) onChanged();
                  return outcome.ok;
                }}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
