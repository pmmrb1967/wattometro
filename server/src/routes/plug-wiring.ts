// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The wiring up to each plug (migration 0040, docs/shelly.md, "Ligação até à tomada").
 *
 *   GET /v1/plug-wiring → {days: PlugWiringDay[]}: the last WIRING_DAYS Lisbon days, oldest first
 */
import type { Hono } from 'hono';
import { BASELINE_DAYS, RECENT_DAYS } from '../../../src/domain/plug-wiring';
import { addDays } from '../../../src/domain/consumption';
import { lisbonDate } from '../../../src/lib/time';
import { listPlugWiring } from '../repo/plug-wiring';
import type { AppEnv, RouteContext } from './context';

/** What the browser compares: the recent days and the usual ones before them. */
export const WIRING_DAYS = BASELINE_DAYS + RECENT_DAYS + 1;

export function plugWiringRoutes(
  app: Hono<AppEnv>,
  { config, now, requireUser }: RouteContext,
): void {
  app.get('/v1/plug-wiring', requireUser, async (c) => {
    const from = addDays(lisbonDate(now()), -WIRING_DAYS);
    return c.json({ days: await listPlugWiring(config.sql, c.get('user').householdId, from) });
  });
}
