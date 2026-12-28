// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * "Início": what the app changed by itself in the tariff (with an undo), and
 * the reference data that needs a look. Closing one is remembered in this
 * browser only.
 */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { isDemo } from '../demo/mode';
import { appliedSocialUpdate, networkPowerMissing } from '../domain/network-power';
import { t } from '../i18n/pt-PT';
import { microToPtInput } from '../lib/money';
import { formatLocalDate, lisbonToday, startOfLisbonDay } from '../lib/time';
import type { HouseholdEnergy } from './household-energy';
import { useSession } from './session';
import { undoSocialUpdate } from './tariff-updates';

const texts = t.home.notices;
const CLOSED_KEY = 'wattometro.notices';
const DAY = 86_400;
/** The automatic change is told for this long. */
const SOCIAL_DAYS = 90;
/** ERSE publishes the offers about once a week. */
const OLD_OFFERS_DAYS = 45;

const daysBetween = (from: string, to: string) =>
  Math.round((startOfLisbonDay(to) - startOfLisbonDay(from)) / DAY);

function closedIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function Notice({ id, action, children }: { id: string; action?: ReactNode; children: ReactNode }) {
  const { me } = useSession();
  const key = `${me.householdId}:${id}`;
  const [closed, setClosed] = useState(() => closedIds().includes(key));
  if (closed) return null;
  const close = () => {
    setClosed(true);
    try {
      localStorage.setItem(CLOSED_KEY, JSON.stringify([...new Set([...closedIds(), key])]));
    } catch {
      // Without storage it only closes for now.
    }
  };
  return (
    <div className="notice-box reminder" role="status">
      {children}
      <div className="actions">
        {action}
        <button type="button" className="secondary" onClick={close}>
          {texts.close}
        </button>
      </div>
    </div>
  );
}

function SocialNotice({
  energy,
  update,
}: {
  energy: HouseholdEnergy;
  update: NonNullable<ReturnType<typeof appliedSocialUpdate>>;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const { before, after } = update;
  async function undo() {
    setState('busy');
    const tariffs = await undoSocialUpdate(energy.tariffs ?? [], update);
    if (tariffs) energy.replaceTariffs(tariffs);
    else setState('failed');
  }
  return (
    <Notice
      id={`social-${after.validFrom}`}
      action={
        <button
          type="button"
          className="secondary"
          disabled={state === 'busy'}
          onClick={() => void undo()}
        >
          {state === 'busy' ? texts.undoing : texts.undo}
        </button>
      }
    >
      <p>
        {texts.social(
          after.validFrom.slice(0, 4),
          [microToPtInput(before.socialPowerPerDay), microToPtInput(after.socialPowerPerDay)],
          [microToPtInput(before.socialEnergyPerKwh), microToPtInput(after.socialEnergyPerKwh)],
        )}{' '}
        <Link to="/definicoes#tarifario">{texts.toTariff}</Link>
      </p>
      {state === 'failed' && <p className="error">{texts.undoFailed}</p>}
    </Notice>
  );
}

export function HomeNotices({ energy }: { energy: HouseholdEnergy }) {
  const { tariffs, tariff } = energy;
  if (isDemo() || !tariffs || !tariff) return null;
  const today = lisbonToday();
  const year = today.slice(0, 4);
  const update = appliedSocialUpdate(tariffs, today);
  const social = update && daysBetween(update.after.validFrom, today) < SOCIAL_DAYS ? update : null;
  // The first two months, until this year's prices are in; the social notice already says it.
  const prices = !social && today.slice(5) < '03-01' && tariff.validFrom < `${year}-01-01`;
  return (
    <>
      {social && <SocialNotice key={social.after.id} energy={energy} update={social} />}
      {prices && (
        <Notice id={`prices-${year}`}>
          <p>
            {texts.prices(year)} <Link to="/definicoes#tarifario">{texts.toTariff}</Link>
          </p>
        </Notice>
      )}
      {networkPowerMissing(today) && (
        <Notice id={`network-${year}`}>
          <p>{texts.networkMissing(year)}</p>
        </Notice>
      )}
    </>
  );
}

/** The ERSE offers have not been updated for a long time. */
export function OldOffersNotice({ dataDate }: { dataDate: string }) {
  if (isDemo() || daysBetween(dataDate, lisbonToday()) <= OLD_OFFERS_DAYS) return null;
  return (
    <Notice id={`offers-${dataDate}`}>
      <p>{texts.oldOffers(formatLocalDate(dataDate))}</p>
    </Notice>
  );
}
