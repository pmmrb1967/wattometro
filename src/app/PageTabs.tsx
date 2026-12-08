// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The tabs under a page's title: one link per view of the page, the current
 * one marked. Every page with more than one view uses them, so they look and
 * behave the same everywhere (Consumo, Potência, Tarifários, Definições). On a
 * narrow phone they scroll sideways, the current one brought into sight.
 */
import { useEffect, useRef } from 'react';
import { Link, NavLink } from 'react-router';

export interface PageTab {
  to: string;
  label: string;
  /** Marked only on this exact path (the page's first tab). */
  end?: boolean;
}

export function PageTabs({
  label,
  tabs,
  current,
}: {
  label: string;
  tabs: readonly PageTab[];
  /** For tabs within one address (Definições' "#tarifario"): the one shown. */
  current?: string;
}) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const marked = nav.current?.querySelector<HTMLElement>('[aria-current="page"]');
    const box = nav.current;
    if (!marked || !box || box.scrollWidth <= box.clientWidth) return;
    const left = marked.offsetLeft - box.offsetLeft;
    box.scrollLeft = left - (box.clientWidth - marked.offsetWidth) / 2;
  }, [current]);
  return (
    <nav ref={nav} className="segmented tabs no-print" aria-label={label}>
      {tabs.map((tab) =>
        current === undefined ? (
          <NavLink key={tab.to} to={tab.to} end={tab.end}>
            {tab.label}
          </NavLink>
        ) : (
          // Replace: changing tab is not a step for the browser's back button.
          <Link
            key={tab.to}
            to={tab.to}
            replace
            aria-current={tab.to === current ? 'page' : undefined}
          >
            {tab.label}
          </Link>
        ),
      )}
    </nav>
  );
}
