// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * "Consumo › Aparelhos": what the named appliances cost over the last days and
 * a day of per-second values ("Ao segundo"), where they are named. Apart from
 * "Consumo" so that page stays about the house as a whole.
 */
import { Link } from 'react-router';
import { t } from '../i18n/pt-PT';
import { ConsumptionTabs } from './ConsumptionTabs';
import { DayEvents } from './DayEvents';
import { useHouseholdEnergy } from './household-energy';
import { AppliancesSummary } from './AppliancesSummary';
import { RecentAppliances } from './RecentAppliances';
import { useRecentAppliances } from './use-recent-appliances';

const texts = t.appliancesPage;

export function Appliances() {
  const energy = useHouseholdEnergy();
  const recent = useRecentAppliances(energy);
  return (
    <>
      <h1>{t.consumption.title}</h1>
      <ConsumptionTabs appliances />
      <p className="lead">{texts.intro}</p>
      <p>
        <Link to="/equipamentos">{texts.equipmentLink}</Link>
      </p>
      {energy.error && <p className="error">{energy.error}</p>}
      {!energy.error && !energy.houseShelly && energy.meters !== null && <p>{texts.noShelly}</p>}
      {energy.houseShelly && <AppliancesSummary energy={energy} recent={recent} />}
      <RecentAppliances energy={energy} state={recent} />
      <DayEvents energy={energy} />
    </>
  );
}
