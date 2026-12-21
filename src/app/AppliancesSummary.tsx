// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The cards at the top of "Consumo › Aparelhos": how many appliances have a
 * name, the one that costs most, what they all cost a month and, with a bi- or
 * tri-hourly tariff, what moving them to the empty hours would save. The
 * figures are the table's (RecentAppliances.tsx), worked out once in the page.
 */
import { SummaryCard, SummaryCards } from '../components/SummaryCards';
import { t } from '../i18n/pt-PT';
import { formatCents } from '../lib/money';
import { useAppliances } from './appliances-store';
import type { HouseholdEnergy } from './household-energy';
import { useSession } from './session';
import type { useRecentAppliances } from './use-recent-appliances';

const texts = t.appliancesPage.summary;

export function AppliancesSummary({
  energy,
  recent: state,
}: {
  energy: HouseholdEnergy;
  recent: ReturnType<typeof useRecentAppliances>;
}) {
  const { me } = useSession();
  const known = useAppliances(me.householdId);
  if (known.kind !== 'ready') return null;
  const named = known.appliances.length;
  const recent = state.active ? state.recent : null;
  const items = recent?.appliances ?? [];
  // The appliances with a cost a month (a tariff known), as label and cents.
  const priced = items.flatMap((item) =>
    item.perMonthCents === null ? [] : [{ label: item.label, cents: item.perMonthCents }],
  );
  const top = priced.reduce<(typeof priced)[number] | null>(
    (best, item) => (best === null || item.cents > best.cents ? item : best),
    null,
  );
  const monthCents = priced.reduce((sum, item) => sum + item.cents, 0);
  const savingCents =
    energy.tariff?.option === 'simple'
      ? 0
      : items.reduce(
          (sum, item) => sum + (item.shiftable ? (item.perMonthSavingCents ?? 0) : 0),
          0,
        );
  const working = state.active && recent === undefined;
  return (
    <SummaryCards label={texts.label}>
      <SummaryCard
        icon="plug"
        label={texts.named}
        value={named === 0 ? texts.none : String(named)}
        detail={named === 0 ? texts.noneHint : texts.namedHint}
        to="/consumo/aparelhos#ao-segundo"
      />
      {named > 0 && (
        <SummaryCard
          icon="bill"
          label={texts.top}
          value={working ? texts.loading : (top?.label ?? texts.noCost)}
          detail={top ? texts.perMonth(formatCents(top.cents)) : null}
          to="/consumo/aparelhos#aparelhos"
        />
      )}
      {named > 0 && (
        <SummaryCard
          icon="chart"
          label={texts.all}
          value={
            working ? texts.loading : priced.length === 0 ? texts.noCost : formatCents(monthCents)
          }
          detail={priced.length === 0 ? null : texts.allHint(recent?.days.length ?? 0)}
          to="/consumo/aparelhos#aparelhos"
        />
      )}
      {savingCents > 0 && (
        <SummaryCard
          icon="night"
          label={texts.empty}
          value={texts.perMonth(formatCents(savingCents))}
          detail={texts.emptyHint}
          tone="saving"
          to="/consumo/aparelhos#aparelhos"
        />
      )}
    </SummaryCards>
  );
}
