// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * "Definições" as tabs, like the other pages' views: one group shown at a
 * time, the one the address names ("/definicoes#tarifario"; every link to the
 * page names a group or a card inside one, "#nuvem"), the first without one.
 * The other groups stay mounted but hidden, so a card's address finds its group
 * and a half-filled form keeps what was typed when the tab changes.
 */
import type { ReactNode } from 'react';
import { PageTabs } from './PageTabs';

import type { GroupEntry } from './use-active-group';

export function SettingsTabs({
  label,
  groups,
  active,
}: {
  label: string;
  groups: readonly GroupEntry[];
  active: string;
}) {
  return (
    <PageTabs
      label={label}
      current={`#${active}`}
      tabs={groups.map(([id, name]) => ({ to: `#${id}`, label: name }))}
    />
  );
}

export function SettingsGroup({
  id,
  active,
  children,
}: {
  id: string;
  active: string;
  children: ReactNode;
}) {
  return (
    <div className="settings-group" data-group={id} hidden={id !== active}>
      {children}
    </div>
  );
}
