// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * A result card's title with what the card is about behind an (i): the card
 * opens on its conclusion, and the explanation is one hover or tap away,
 * instead of a paragraph between the title and the number.
 */
import { InfoTip } from './InfoTip';

export function CardTitle({ title, info }: { title: string; info: string }) {
  return (
    <h2 className="has-info">
      {title}
      <InfoTip text={info} inline />
    </h2>
  );
}
