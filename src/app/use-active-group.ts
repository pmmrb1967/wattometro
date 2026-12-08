// SPDX-License-Identifier: AGPL-3.0-or-later
/** Which tab of "Definições" the address names (SettingsGroup.tsx). */
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';

export type GroupEntry = readonly [id: string, name: string];

/** The group the address names: itself, the group holding the card it names, or the first. */
export function useActiveGroup(groups: readonly GroupEntry[]): string {
  const { hash } = useLocation();
  const id = decodeURIComponent(hash.slice(1));
  const direct = groups.some(([group]) => group === id) ? id : null;
  const [holder, setHolder] = useState<{ id: string; group: string | null } | null>(null);
  useEffect(() => {
    if (direct !== null || id === '') return;
    // A card inside a group: looked for once the page is drawn.
    const frame = requestAnimationFrame(() => {
      const card = document.getElementById(id);
      setHolder({ id, group: card?.closest<HTMLElement>('[data-group]')?.dataset.group ?? null });
    });
    return () => cancelAnimationFrame(frame);
  }, [id, direct]);
  const held = holder?.id === id ? holder.group : null;
  return direct ?? held ?? groups[0]?.[0] ?? '';
}
