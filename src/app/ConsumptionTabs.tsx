// SPDX-License-Identifier: AGPL-3.0-or-later
/** "Visão geral · Relatório · Aparelhos": the pages of Consumo, the current one marked. */
import { useEffect } from 'react';
import { PageTabs } from './PageTabs';
import { t } from '../i18n/pt-PT';

const texts = t.consumption.tabs;

/** Whether "Aparelhos" showed last time, so the tabs do not change while the page loads. */
const REMEMBERED = 'wm-consumption-appliances';

function remembered(): boolean {
  try {
    return localStorage.getItem(REMEMBERED) === '1';
  } catch {
    return false;
  }
}

function remember(appliances: boolean): void {
  try {
    localStorage.setItem(REMEMBERED, appliances ? '1' : '0');
  } catch {
    // Private mode or storage blocked: the tab just waits for the data.
  }
}

/** `appliances`: whether the house has a Shelly; null while that is not known yet. */
export function ConsumptionTabs({ appliances }: { appliances: boolean | null }) {
  useEffect(() => {
    if (appliances !== null) remember(appliances);
  }, [appliances]);
  const show = appliances ?? remembered();
  return (
    <PageTabs
      label={texts.label}
      tabs={[
        { to: '/consumo', label: texts.overview, end: true },
        { to: '/consumo/relatorio', label: texts.report },
        ...(show ? [{ to: '/consumo/aparelhos', label: texts.appliances }] : []),
      ]}
    />
  );
}
