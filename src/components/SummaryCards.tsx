// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The cards at the top of a page: its conclusions at a glance, each one a link
 * to the part of the page (or the tab) with the detail. The look follows the
 * summary cards of Faturómetro and IFAnalysis: an icon, a small label, the
 * figure and a short line. The figures are the ones the page already works out;
 * the section below keeps the detail, not the figure again.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router';

/** Outline icons, 24×24, in the strokes of the menu's (NavIcon.tsx). */
const ICONS = {
  // A bill with lines
  bill: ['M6 2h12v20l-3-2-3 2-3-2-3 2z', 'M9 7h6M9 11h6M9 15h3'],
  // A crescent moon: what stays on at night
  night: ['M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z'],
  // Bar chart
  chart: ['M3 21h18', 'M6 17v-5', 'M10.5 17V7', 'M15 17v-7', 'M19.5 17V4'],
  // A target: the tier to have
  target: [
    'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
    'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
    'M12 12h.01',
  ],
  // A price tag, as the menu's Tarifários
  tag: ['M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z', 'M7.5 7.5h.01'],
  // A plug
  plug: ['M9 2v5M15 2v5', 'M6 7h12v4a6 6 0 0 1-12 0z', 'M12 17v5'],
  // Lightning bolt
  bolt: ['M13 2 4 14h7l-1 8 9-12h-7z'],
  // A line with a spike
  peak: ['M2 18h5l3-12 4 16 3-8h5'],
  // A plug crossed out: no power
  outage: ['M9 2v5M15 2v5', 'M6 7h12v4a6 6 0 0 1-12 0z', 'M12 17v5', 'M3 3l18 18'],
  // Sine wave, as the menu's Qualidade
  wave: ['M2 12c2.5-7 5.5-7 8 0s5.5 7 8 0', 'M18 12c1-2.8 2-4 4-4'],
  // A day on a calendar with a mark
  unusual: ['M4 5h16v16H4z', 'M4 9h16', 'M8 3v4M16 3v4', 'M12 12v4M12 18.5h.01'],
} as const;

export type SummaryIcon = keyof typeof ICONS;

/** saving: good news in euros (green); attention: something to look at (amber bar). */
export type SummaryTone = 'neutral' | 'saving' | 'attention';

export function SummaryCards({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="summary-cards" role="group" aria-label={label}>
      {children}
    </div>
  );
}

export function SummaryCard({
  icon,
  label,
  value,
  detail,
  tone = 'neutral',
  to,
}: {
  icon: SummaryIcon;
  label: string;
  value: string;
  detail?: string | null;
  tone?: SummaryTone;
  /** Where the detail is: a part of the page ("/consumo#previsao") or a tab. */
  to: string;
}) {
  return (
    <Link to={to} className={`summary-card tone-${tone}`}>
      <span className="summary-icon" aria-hidden="true">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {ICONS[icon].map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
      </span>
      <span className="summary-body">
        <span className="summary-label">{label}</span>
        <strong className="summary-value">{value}</strong>
        {detail && <span className="summary-detail">{detail}</span>}
      </span>
    </Link>
  );
}
