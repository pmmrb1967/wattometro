// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What is on a plug and its uses today (docs/shelly.md, "O que está ligado"):
 * the user says what is plugged in now, or names a use afterwards ("O que
 * era?"). Only for a plug for several appliances: one the user tied to its
 * appliances in Definições (applianceLabels) is named by that.
 */
import { useEffect, useId, useState } from 'react';
import { labelOfUse, pluggedAt, type PlugLabel } from '../domain/plug-labels';
import { t } from '../i18n/pt-PT';
import { formatDuration, formatLisbonTime, lisbonDate } from '../lib/time';
import { formatPower } from '../lib/units';
import { applianceCostCents } from '../domain/appliance-cost';
import type { Tariff } from '../domain/tariff';
import { formatCents } from '../lib/money';
import { plugUses, quartersOfUse, type PlugTrace, type PlugUse } from '../nilm/plug-check';
import { nameUse, setPlugged, type Device } from './api';
import { loadPlugTraces } from './plug-traces';

/** A name, typed or picked from the names known (appliances and what was on the plugs). */
function NameForm({
  label,
  initial,
  names,
  onSave,
  onCancel,
  onNothing,
}: {
  label: string;
  initial: string;
  names: readonly string[];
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
      <input
        id={id}
        list={`${id}-names`}
        value={value}
        maxLength={60}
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

/** One use of the plug today, named or with "O que era?". */
function UseLine({
  use,
  costCents,
  named,
  names,
  onName,
}: {
  use: PlugUse;
  /** What it cost (appliance-cost.ts); null without a tariff. */
  costCents: number | null;
  named: PlugLabel | null;
  names: readonly string[];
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
          initial={named?.label ?? ''}
          names={names}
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
  return (
    <li>
      {what}
      {' · '}
      {named ? (
        <button type="button" className="link-button" onClick={() => setEditing(true)}>
          {named.label}
        </button>
      ) : (
        <button type="button" className="link-button" onClick={() => setEditing(true)}>
          {texts.whatWasIt}
        </button>
      )}
    </li>
  );
}

export function PlugToday({
  householdId,
  device,
  devices,
  labels,
  names,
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
  const [trace, setTrace] = useState<PlugTrace | null>(null);
  const day = lisbonDate(now);
  const deviceId = device?.id;
  const fixed = device?.applianceLabels != null;

  useEffect(() => {
    if (!deviceId || fixed) return;
    let live = true;
    void loadPlugTraces(householdId, [`${deviceId}:0`], devices, day).then((traces) => {
      if (live) setTrace(traces[0] ?? null);
    });
    return () => {
      live = false;
    };
    // The devices' list changes every poll; the plug's energy says when there is more to see.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [householdId, deviceId, fixed, day, energyWh]);

  if (!device || fixed) return null;
  const uses = trace ? plugUses(trace) : [];
  const costOf = (use: PlugUse) => {
    if (!trace || !tariff) return null;
    const quarters = quartersOfUse(trace, use);
    return applianceCostCents(quarters, house ?? quarters, tariff);
  };
  // Agora's `now` is its last refresh: what was said since then counts already.
  const said = labels.filter((label) => label.deviceId === device.id).map((label) => label.start);
  const plugged = pluggedAt(labels, device.id, Math.max(now, ...said));
  return (
    <div className="plug-today">
      {editing ? (
        <NameForm
          label={texts.pluggedLabel}
          initial={plugged?.label ?? ''}
          names={names}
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
          {plugged ? texts.pluggedNow(plugged.label, formatLisbonTime(plugged.start)) : null}{' '}
          <button type="button" className="link-button" onClick={() => setEditing(true)}>
            {plugged ? texts.change : texts.sayPlugged}
          </button>
        </p>
      )}
      {uses.length > 0 && (
        <>
          <p className="hint">{texts.usesTitle}</p>
          <ul className="plug-uses">
            {uses.map((use) => (
              <UseLine
                key={use.start}
                use={use}
                costCents={costOf(use)}
                named={labelOfUse(labels, device.id, use)}
                names={names}
                onName={async (name) => {
                  const outcome = await nameUse(device.id, {
                    start: use.start,
                    end: use.end,
                    label: name,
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
