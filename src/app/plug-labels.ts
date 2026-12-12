// SPDX-License-Identifier: AGPL-3.0-or-later
/** Today's labels of the plugs (src/domain/plug-labels.ts), for Agora (PlugToday.tsx). */
import { useCallback, useEffect, useState } from 'react';
import type { PlugLabel } from '../domain/plug-labels';
import { lisbonDate, startOfLisbonDay } from '../lib/time';
import { fetchPlugLabels } from './api';

/** Today's labels of every plug, again when asked (after a change). */
export function usePlugLabels(now: number): {
  labels: PlugLabel[];
  reload: () => void;
} {
  const [labels, setLabels] = useState<PlugLabel[]>([]);
  const [version, setVersion] = useState(0);
  const day = lisbonDate(now);
  useEffect(() => {
    let live = true;
    void fetchPlugLabels(startOfLisbonDay(day), Math.floor(Date.now() / 1000) + 60).then(
      (outcome) => {
        if (live && outcome.ok) setLabels(outcome.labels);
      },
    );
    return () => {
      live = false;
    };
  }, [day, version]);
  return { labels, reload: useCallback(() => setVersion((v) => v + 1), []) };
}
