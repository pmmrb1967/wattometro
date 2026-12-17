// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What was on each plug, and when (migration 0038, docs/shelly.md, "O que está ligado").
 *
 *   GET    /v1/plug-labels?from&to          → {labels: PlugLabel[]} overlapping [from, to) (≤ 31 days)
 *   PUT    /v1/devices/:id/plugged {label}  → 204: plugged in from now on (null: nothing said);
 *                                            what was before ends now; 404 not a plug of the household
 *   POST   /v1/devices/:id/uses {start, end, label, signature?} → 201 {label}: one use named
 *                                            afterwards, replacing a name it overlaps, with how it
 *                                            looked on the plug (migration 0042); 404 as above
 *   GET    /v1/plug-uses/known              → {labels: PlugLabel[]}: the latest uses named with
 *                                            how they looked (src/nilm/plug-recognise.ts)
 *   DELETE /v1/plug-labels/:id              → 204; 404 not the household's
 *
 * A name said on a plug that the house's equipment does not have yet is added
 * to it, with nothing but the name (ensureEquipment, repo/equipment.ts).
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  deletePlugLabel,
  listKnownUses,
  listPlugLabels,
  nameUse,
  setPlugged,
} from '../repo/plug-labels';
import { ensureEquipment } from '../repo/equipment';
import { ApplianceLabel, epoch, rangeQuery, type AppEnv, type RouteContext } from './context';

const PluggedBody = z.object({ label: ApplianceLabel.nullable() });

/** A use is at most a day long (a heater left on). */
const MAX_USE_S = 86_400;

/** Watts a plug can measure (16 A at 253 V is ~4 kW). */
const watts = z.number().int().min(0).max(10_000);

const Signature = z.object({
  powerW: watts,
  peakW: watts,
  periodS: z.number().int().min(1).max(3600).nullable(),
});

const UseBody = z
  .object({ start: epoch, end: epoch, label: ApplianceLabel, signature: Signature.optional() })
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

  app.get('/v1/plug-uses/known', requireUser, async (c) =>
    c.json({ labels: await listKnownUses(config.sql, c.get('user').householdId) }),
  );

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
    if (!done) return c.json({ error: 'not_found' }, 404);
    if (parsed.data.label !== null) {
      await ensureEquipment(config.sql, c.get('user').householdId, parsed.data.label, now());
    }
    return c.body(null, 204);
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
    if (!label) return c.json({ error: 'not_found' }, 404);
    await ensureEquipment(config.sql, c.get('user').householdId, parsed.data.label, now());
    return c.json({ label }, 201);
  });

  app.delete('/v1/plug-labels/:id', requireUser, async (c) => {
    const done = await deletePlugLabel(config.sql, c.get('user').householdId, c.req.param('id'));
    return done ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  });
}
