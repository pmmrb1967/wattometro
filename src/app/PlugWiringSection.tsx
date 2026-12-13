// SPDX-License-Identifier: AGPL-3.0-or-later
/** The wiring up to each plug (src/domain/plug-wiring.ts), on the quality page. */
import { useEffect, useMemo, useState } from 'react';
import { HowItWorks } from '../components/HowItWorks';
import { plugWiring, type PlugWiring, type WiringDay } from '../domain/plug-wiring';
import { t } from '../i18n/pt-PT';
import { formatLocalDate, lisbonToday } from '../lib/time';
import { formatAmps, formatOhms, formatVolts } from '../lib/units';
import { fetchDevices, fetchPlugWiring, type Device } from './api';

const texts = t.quality.wiring;

function PlugLine({ plug, name }: { plug: PlugWiring; name: string }) {
  const { recent, usual } = plug;
  return (
    <li>
      <strong>{name}</strong>
      {recent ? (
        <p>
          {texts.recent(
            formatOhms(recent.resistanceMohm),
            formatAmps(recent.currentMa),
            formatVolts(Math.round(recent.dropMv / 100)),
          )}
        </p>
      ) : (
        <p className="hint">{texts.noRecent}</p>
      )}
      {recent && usual && (
        <p className={plug.rising ? 'error' : 'hint'}>
          {plug.rising
            ? texts.rising(formatOhms(usual.resistanceMohm), formatOhms(recent.resistanceMohm))
            : texts.steady(formatOhms(usual.resistanceMohm))}
        </p>
      )}
      {recent && !usual && <p className="hint">{texts.firstWeeks}</p>}
      {plug.byDay.length > 0 && (
        <details className="adjust">
          <summary>{texts.byDay}</summary>
          <ul className="hint">
            {[...plug.byDay].reverse().map(({ day, wiring }) => (
              <li key={day}>
                {texts.day(
                  formatLocalDate(day),
                  formatOhms(wiring.resistanceMohm),
                  wiring.onMinutes,
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

export function PlugWiringSection() {
  const [days, setDays] = useState<WiringDay[] | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);

  useEffect(() => {
    let active = true;
    void Promise.all([fetchDevices(), fetchPlugWiring()]).then(([listed, wiring]) => {
      if (!active) return;
      if (listed.ok) setDevices(listed.devices);
      setDays(wiring.ok ? wiring.days : []);
    });
    return () => {
      active = false;
    };
  }, []);

  const plugs = useMemo(() => (days ? plugWiring(days, lisbonToday()) : []), [days]);
  const hasPlugs = devices.some((device) => device.role !== 'house');
  if (days === null || !hasPlugs) return null;
  const nameOf = (id: string) => devices.find((device) => device.id === id)?.name ?? id;

  return (
    <section className="card">
      <h2>{texts.title}</h2>
      <p className="hint">{texts.intro}</p>
      {plugs.length === 0 ? (
        <p>{texts.none}</p>
      ) : (
        <ul className="plug-wiring">
          {plugs.map((plug) => (
            <PlugLine key={plug.deviceId} plug={plug} name={nameOf(plug.deviceId)} />
          ))}
        </ul>
      )}
      <HowItWorks>
        <ul className="hint caveats">
          {texts.caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      </HowItWorks>
    </section>
  );
}
