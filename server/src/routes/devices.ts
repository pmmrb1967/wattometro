// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The Shelly devices: their tokens, and what they send (ingest.ts).
 *
 *   GET  /v1/devices           → {devices: DeviceView[]} (not revoked)
 *   POST /v1/devices           {name, role?} → 201 {device: DeviceView, token} (the token is never
 *                              shown again; role 'house' by default: src/domain/device-role.ts)
 *   PUT    /v1/devices/:id     {name, role?, canShed?, keepOn?, keepOnNote?, applianceLabels?,
 *                              leftOnAfterMin?} → 204,
 *                              renamed, and what else is given changed (the token stays; keepOn
 *                              clears canShed; applianceLabels, null for several, forgets `other`)
 *   POST   /v1/devices/:id/other/dismiss → 204: the warning of another appliance on the plug
 *                              (plug-appliance.ts) forgotten until another use; 404 not this
 *                              household's
 *   POST   /v1/devices/:id/switch {on} → 202: an order for a plug's or circuit's relay, sent
 *                              in the answer to its next POST /v1/ingest (repo/switches.ts); 404
 *                              for the house's Shelly or another household's device
 *   DELETE /v1/devices/:id     → 204, the device's token stops working
 *   POST /v1/ingest            Authorization: Bearer <device token>; payload in ingest.ts →
 *                              {stored, duplicates, rejected, now, cmd?: {id, on}}; 400, 401, 413,
 *                              429 (Retry-After)
 *   GET  /v1/ingest/missing?c&from&to&limit?  Authorization: Bearer <device token> →
 *                              {missing: [[start, end)…], now}: the minutes of channel c in
 *                              [from, to) (whole minutes, ≤ 11 days) not stored, the oldest
 *                              `limit` gaps at most, to fill from the Shelly's own minute log
 *                              (scripts/shelly-backfill.ts, shelly/wattometro.js 0.4.0+; 0.4.1 without running out of memory)
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { DEVICE_ROLES } from '../../../src/domain/device-role';
import { hashDeviceToken, newDeviceToken } from '../auth';
import { DEFAULT_REQUESTS_PER_MINUTE, ingest, MAX_INGEST_BYTES } from '../ingest';
import {
  createDevice,
  dismissPlugOther,
  findActiveDeviceByTokenHash,
  listDevices,
  revokeDevice,
  updateDevice,
  type Device,
} from '../repo/devices';
import { MAX_APPLIANCES } from '../repo/appliances';
import { LEFT_ON_MAX_MIN, LEFT_ON_MIN_MIN } from '../../../src/domain/plug-left-on';
import { missingMinutes } from '../repo/readings';
import { listCommands, orderSwitch, type SwitchCommand } from '../repo/switches';
import { shedAfterIngest } from '../shed';
import { switchNow } from '../plug-link/switch-now';
import { epoch, type AppEnv, type RouteContext } from './context';

export const MAX_DEVICE_NAME = 60;

export const MAX_KEEP_ON_NOTE = 80;

/** As an appliance's name may be (routes/nilm.ts). */
const MAX_APPLIANCE_LABEL = 60;

const DeviceBody = z.object({
  name: z.string().trim().min(1).max(MAX_DEVICE_NAME),
  role: z.enum(DEVICE_ROLES).optional(),
  canShed: z.boolean().optional(),
  keepOn: z.boolean().optional(),
  keepOnNote: z
    .string()
    .trim()
    .max(MAX_KEEP_ON_NOTE)
    .transform((note) => (note === '' ? null : note))
    .nullable()
    .optional(),
  /** What is plugged into it: appliance names (src/domain/plug-appliance.ts); null for several. */
  applianceLabels: z
    .array(z.string().trim().min(1).max(MAX_APPLIANCE_LABEL))
    .max(MAX_APPLIANCES)
    .transform((labels) => (labels.length === 0 ? null : [...new Set(labels)]))
    .nullable()
    .optional(),
  /** Tell when it has drawn power this long, min (src/domain/plug-left-on.ts); null: never. */
  leftOnAfterMin: z.number().int().min(LEFT_ON_MIN_MIN).max(LEFT_ON_MAX_MIN).nullable().optional(),
});

const SwitchBody = z.object({ on: z.boolean() });

/** The Shelly keeps "at least 10 days" of minutes (docs/shelly.md, "Registo interno"). */
export const MAX_MISSING_SPAN = 11 * 86_400;

const MissingQuery = z
  .object({
    c: z.coerce.number().int().min(0).max(3),
    from: epoch.refine((ts) => ts % 60 === 0),
    to: epoch.refine((ts) => ts % 60 === 0),
    limit: z.coerce.number().int().min(1).max(1000).optional(),
  })
  .refine(({ from, to }) => from < to && to - from <= MAX_MISSING_SPAN);

const commandView = (command: SwitchCommand | undefined) =>
  command
    ? {
        on: command.turnOn,
        source: command.source,
        createdAt: command.createdAt,
        doneAt: command.doneAt,
      }
    : null;

const deviceView = (device: Device, command?: SwitchCommand) => ({
  id: device.id,
  name: device.name,
  role: device.role,
  model: device.model,
  firmware: device.firmware,
  scriptVersion: device.scriptVersion,
  createdAt: device.createdAt,
  lastSeenAt: device.lastSeenAt,
  ...device.switching,
  applianceLabels: device.plugged.applianceLabels,
  other: device.plugged.other,
  leftOnAfterMin: device.plugged.leftOnAfterMin,
  command: commandView(command),
});

const BEARER = /^Bearer (\S{1,200})$/;

export function devicesRoutes(
  app: Hono<AppEnv>,
  { config, now, requireUser, body }: RouteContext,
): void {
  app.get('/v1/devices', requireUser, async (c) => {
    const householdId = c.get('user').householdId;
    const [devices, commands] = await Promise.all([
      listDevices(config.sql, householdId),
      listCommands(config.sql, householdId),
    ]);
    const byDevice = new Map(commands.map((command) => [command.deviceId, command]));
    return c.json({
      devices: devices
        .filter((d) => d.revokedAt === null)
        .map((device) => deviceView(device, byDevice.get(device.id))),
    });
  });

  // A plug's or circuit's relay, ordered by the user: at once over its fast channel (200
  // {done: true}), or with its next minute (202).
  app.post('/v1/devices/:id/switch', requireUser, async (c) => {
    const parsed = await body(c, SwitchBody);
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    const householdId = c.get('user').householdId;
    const deviceId = c.req.param('id');
    const at = now();
    const ordered = await orderSwitch(
      config.sql,
      householdId,
      deviceId,
      { turnOn: parsed.data.on, source: 'user' },
      at,
    );
    if (!ordered) return c.json({ error: 'not_found' }, 404);
    const order = { id: ordered.id, turnOn: parsed.data.on };
    if (await switchNow(config.sql, config.plugLink, householdId, deviceId, order, at)) {
      return c.json({ done: true }, 200);
    }
    return c.body(null, 202);
  });

  app.post('/v1/devices', requireUser, async (c) => {
    const parsed = await body(c, DeviceBody);
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    const token = newDeviceToken();
    const device = await createDevice(
      config.sql,
      {
        householdId: c.get('user').householdId,
        name: parsed.data.name,
        role: parsed.data.role,
        tokenHash: await hashDeviceToken(token),
      },
      now(),
    );
    return c.json({ device: deviceView(device), token }, 201);
  });

  app.put('/v1/devices/:id', requireUser, async (c) => {
    const parsed = await body(c, DeviceBody);
    if (!parsed.success) return c.json({ error: 'invalid_request' }, 400);
    await updateDevice(config.sql, c.get('user').householdId, c.req.param('id'), parsed.data);
    return c.body(null, 204);
  });

  app.post('/v1/devices/:id/other/dismiss', requireUser, async (c) => {
    const done = await dismissPlugOther(
      config.sql,
      c.get('user').householdId,
      c.req.param('id'),
      now(),
    );
    return done ? c.body(null, 204) : c.json({ error: 'not_found' }, 404);
  });

  app.delete('/v1/devices/:id', requireUser, async (c) => {
    await revokeDevice(config.sql, c.get('user').householdId, c.req.param('id'), now());
    return c.body(null, 204);
  });

  app.get('/v1/ingest/missing', async (c) => {
    const token = BEARER.exec(c.req.header('Authorization') ?? '')?.[1];
    const device = token
      ? await findActiveDeviceByTokenHash(config.sql, await hashDeviceToken(token))
      : null;
    if (!device) return c.json({ error: 'unauthenticated' }, 401);
    const parsed = MissingQuery.safeParse(c.req.query());
    if (!parsed.success || parsed.data.to > now() + 120) {
      return c.json({ error: 'invalid_request' }, 400);
    }
    const { c: channel, from, to, limit } = parsed.data;
    const missing = await missingMinutes(
      config.sql,
      device.householdId,
      device.id,
      channel,
      from,
      to,
    );
    return c.json({ missing: missing.slice(0, limit), now: now() });
  });

  app.post('/v1/ingest', async (c) => {
    const token = BEARER.exec(c.req.header('Authorization') ?? '')?.[1];
    const device = token
      ? await findActiveDeviceByTokenHash(config.sql, await hashDeviceToken(token))
      : null;
    if (!device) return c.json({ error: 'unauthenticated' }, 401);
    if (Number(c.req.header('Content-Length') ?? 0) > MAX_INGEST_BYTES) {
      return c.json({ error: 'payload_too_large' }, 413);
    }
    const at = now();
    const outcome = await ingest(config.sql, device, await c.req.text(), at, {
      requestsPerMinute: config.ingestRequestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE,
    });
    if (outcome.ok) {
      const { stored, duplicates, rejected, latest, command } = outcome;
      // The house's minute may switch sheddable plugs off or back on (shed.ts).
      if (latest) {
        const orders = await shedAfterIngest(config.sql, device, latest, at);
        // At once where the plug has its channel; else with its next minute.
        for (const order of orders) {
          await switchNow(
            config.sql,
            config.plugLink,
            device.householdId,
            order.deviceId,
            order,
            at,
          );
        }
      }
      // The server's clock: the script corrects its own when it is off (shelly/wattometro.js).
      return c.json({
        stored,
        duplicates,
        rejected,
        now: at,
        ...(command ? { cmd: command } : {}),
      });
    }
    if (outcome.status === 429) {
      c.header('Retry-After', String(outcome.retryAfter));
      return c.json({ error: outcome.error, retryAfter: outcome.retryAfter }, 429);
    }
    return c.json({ error: outcome.error }, outcome.status);
  });
}
