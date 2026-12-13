// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The plugs' fast channel (docs/shelly.md, "Ligar e desligar"; plug-link/).
 *
 *   GET  /v1/plugs/link?token=…        the plug's WebSocket (Ws.SetConfig on the plug): 101;
 *                                      403 unknown token; 426 not a WebSocket; 503 no channel here
 *   POST /v1/devices/:id/link-token    → 201 {token}: a new token for it, shown once, replacing
 *                                      the old (a socket open with the old one stays until it drops);
 *                                      404 not a plug or circuit of the household
 */
import type { Hono } from 'hono';
import { hashDeviceToken, newDeviceToken } from '../auth';
import { findLinkDevice, setLinkToken } from '../repo/devices';
import type { AppEnv, RouteContext } from './context';

/** A token as newDeviceToken makes them, and nothing longer. */
const MAX_TOKEN = 200;

export function plugLinkRoutes(app: Hono<AppEnv>, { config, requireUser }: RouteContext): void {
  app.get('/v1/plugs/link', async (c) => {
    const token = c.req.query('token') ?? '';
    if (token === '' || token.length > MAX_TOKEN) return c.json({ error: 'forbidden' }, 403);
    const device = await findLinkDevice(config.sql, await hashDeviceToken(token));
    if (!device) return c.json({ error: 'forbidden' }, 403);
    if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
      return c.json({ error: 'upgrade_required' }, 426);
    }
    if (!config.plugLink) return c.json({ error: 'not_configured' }, 503);
    return config.plugLink.connect(device.householdId, device.id, c.req.raw);
  });

  app.post('/v1/devices/:id/link-token', requireUser, async (c) => {
    const token = newDeviceToken();
    const done = await setLinkToken(
      config.sql,
      c.get('user').householdId,
      c.req.param('id'),
      await hashDeviceToken(token),
    );
    return done ? c.json({ token }, 201) : c.json({ error: 'not_found' }, 404);
  });
}
