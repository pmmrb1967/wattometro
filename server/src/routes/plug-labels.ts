// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What was on each plug, and when (migration 0038, docs/shelly.md, "O que está ligado").
 *
 *   GET    /v1/plug-labels?from&to          → {labels: PlugLabel[]} overlapping [from, to) (≤ 31 days)
 *   PUT    /v1/devices/:id/plugged {label}  → 204: plugged in from now on (null: nothing said);
 *                                            what was before ends now; 404 not a plug of the household
 *   POST   /v1/devices/:id/uses {start, end, label} → 201 {label}: one use named afterwards,
 *                                            replacing a name it overlaps; 404 as above
 *   DELETE /v1/plug-labels/:id              → 204; 404 not the household's
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { deletePlugLabel, listPlugLabels, nameUse, setPlugged } from '../repo/plug-labels';
import { ApplianceLabel, epoch, rangeQuery, type AppEnv, type RouteContext } from './context';

const PluggedBody = z.object({ label: ApplianceLabel.nullable() });

/** A use is at most a day long (a heater left on). */
const MAX_USE_S = 86_400;

const UseBody = z
  .object({ start: epoch, end: epoch, label: ApplianceLabel })
  .refine(({ start, end }) => start < end && end - start <= MAX_USE_S);

export function plugLabelsRoutes(
  app: Hono<AppEnv>,
  { config, now, requireUser, body }: RouteContext,
): void {
  app.get('/v1/plug-labels', requireUser, async (c) => {
    const parsed = rangeQuery(31).safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    const { from, to } = parsed.data;
    return c.json({
      labels: await listPlugLabels(config.sql, c.get('user').householdId, from, to),
    });
  });

  app.put('/v1/devices/:id/plugged', requireUser, async (c) => {
    const parsed = await body(c, PluggedBody);
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    const done = await setPlugged(
      config.sql,
      c.get('user').householdId,
      c.req.param('id'),
      parsed.data.label,
      now(),
    );
    return done ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  });

  app.post('/v1/devices/:id/uses', requireUser, async (c) => {
    const parsed = await body(c, UseBody);
    if (!parsed.success || parsed.data.start > now()) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const label = await nameUse(
      config.sql,
      c.get('user').householdId,
      c.req.param('id'),
      parsed.data,
      now(),
    );
    return label ? c.json({ label }, 201) : c.json({ error: 'not_found' }, 404);
  });

  app.delete('/v1/plug-labels/:id', requireUser, async (c) => {
    const done = await deletePlugLabel(config.sql, c.get('user').householdId, c.req.param('id'));
    return done ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  });
}
