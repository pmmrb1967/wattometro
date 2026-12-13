// SPDX-License-Identifier: AGPL-3.0-or-later
/** Cloudflare Worker entry point. Configuration in server/wrangler.toml. */
import { checkAlerts } from './alerts';
import { checkPlugAppliances } from './plug-appliance';
import { createApp, DEFAULT_ROWS_READ_LIMIT } from './app';
import { d1, type Sql } from './db';
import {
  adminEmails,
  allowedOrigins,
  googleApp,
  positiveInteger,
  vapidKeys,
  type Env,
} from './env';
import { listHouseholdIds } from './repo/households';
import { addUsage, utcDay } from './repo/usage';
import { syncOmie } from './omie';
import { runMaintenance } from './rollups';
import { durablePlugLink } from './plug-link/durable';

// The Durable Object class the runtime instantiates (server/wrangler.toml).
export { PlugLinks } from './plug-link/durable';

interface ScheduledEventLike {
  scheduledTime: number;
}
interface ContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

/** Adds what this request or Cron run read and wrote to today's counts (repo/usage.ts). */
async function countRowsRead(sql: Sql): Promise<void> {
  try {
    await addUsage(
      sql,
      utcDay(Math.floor(Date.now() / 1000)),
      sql.rowsRead?.() ?? 0,
      sql.rowsWritten?.() ?? 0,
    );
  } catch {
    // Past the daily limit the count cannot be written either; it is not needed then.
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ContextLike): Promise<Response> {
    const limitMb = positiveInteger(env.DATABASE_LIMIT_MB);
    const rowsReadLimit = positiveInteger(env.ROWS_READ_LIMIT);
    const sql = d1(env.DB);
    const app = createApp({
      sql,
      sessionSecret: env.SESSION_SECRET,
      ...(vapidKeys(env) ? { vapid: vapidKeys(env) } : {}),
      ...(env.AI_KEY_SECRET ? { aiKeySecret: env.AI_KEY_SECRET } : {}),
      ...(env.AI ? { ai: env.AI } : {}),
      ...(googleApp(env) ? { google: googleApp(env) } : {}),
      allowedOrigins: allowedOrigins(env),
      ingestRequestsPerMinute: positiveInteger(env.INGEST_REQUESTS_PER_MINUTE),
      ...(limitMb !== undefined ? { databaseLimitBytes: limitMb * 1000 * 1000 } : {}),
      ...(rowsReadLimit !== undefined ? { rowsReadLimit } : {}),
      adminEmails: adminEmails(env),
      ...(env.PLUG_LINKS ? { plugLink: durablePlugLink(env.PLUG_LINKS) } : {}),
    });
    const response = await app.fetch(request);
    ctx.waitUntil(countRowsRead(sql));
    return response;
  },

  /** Cron (server/wrangler.toml): rollups, retention, database size, tomorrow's prices, then the alerts. */
  async scheduled(event: ScheduledEventLike, env: Env): Promise<void> {
    const sql = d1(env.DB);
    try {
      const now = Math.floor(event.scheduledTime / 1000);
      await runMaintenance(sql, now, {
        retention1mDays: positiveInteger(env.RETENTION_1M_DAYS),
        retention1sDays: positiveInteger(env.RETENTION_1S_DAYS),
        plugRetention1mDays: positiveInteger(env.PLUG_RETENTION_1M_DAYS),
        plugRetention1sDays: positiveInteger(env.PLUG_RETENTION_1S_DAYS),
      });
      await syncOmie(sql, now);
      const vapid = vapidKeys(env);
      const rowsReadLimit = positiveInteger(env.ROWS_READ_LIMIT) ?? DEFAULT_ROWS_READ_LIMIT;
      for (const householdId of await listHouseholdIds(sql)) {
        // For "Agora" too, so with or without push.
        const plugNews = await checkPlugAppliances(sql, householdId, now);
        if (vapid) await checkAlerts(sql, householdId, now, { vapid, rowsReadLimit }, plugNews);
      }
    } finally {
      await countRowsRead(sql);
    }
  },
};
