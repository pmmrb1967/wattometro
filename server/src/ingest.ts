// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * POST /v1/ingest: minutes sent by shelly/wattometro.js. The payload format is
 * versioned (`v`) so installed scripts keep working as the server evolves
 * (CLAUDE.md, rule 8). Every minute is validated on its own: a bad one is
 * counted as rejected and the rest are stored. A resent minute is a duplicate,
 * never a second row, so the script can always resend after a failure.
 *
 * Payload, format 1 (short keys: the Shelly sends at most 8192 bytes per request):
 *   {v: 1, sv: script version, m?: model, fw?: firmware, b?: boot time (epoch s, script
 *    0.2.0+, for outages: docs/voltage.md), o?: the relay is on (plug script plug-0.2.0+),
 *    k?: the id of the last order applied (the same), min: [Minute, …]}
 *   Minute = {t: start (epoch s, multiple of 60), c: channel, n: seconds with a reading,
 *             e: Wh, pa/pn/px: W avg/min/max, va/vn/vx: dV avg/min/max, pf: ΣP/ΣS %,
 *             p?, q?, u?: 60 × (int | null), active W, non-active var, dV,
 *             sx?: highest apparent power VA, for a minute without p/q/u (taken from the
 *             Shelly's own minute log, docs/shelly.md "Registo interno")}
 *
 * The answer brings `cmd: {id, on}` while a plug or circuit has an order to
 * apply (repo/switches.ts, docs/shelly.md "Ligar e desligar"); a script that
 * does not know it ignores it, so the format stays 1.
 *
 * Minutes older than the rollups' LATE_SECONDS (a backfill from the Shelly's log)
 * move the rollups back, so the next Cron run recomputes their quarter hours and days.
 */
import { z } from 'zod';
import { encodeSeconds, MAX_INT16, SECONDS_PER_MINUTE } from '../../src/lib/readings-1s';
import type { Sql } from './db';
import { deviceSeenStatement, type IngestDevice } from './repo/devices';
import { bootStatement } from './repo/quality';
import { minuteStatements, type MinuteReading } from './repo/readings';
import { ackStatement, pendingCommand } from './repo/switches';
import { getState, setState } from './repo/rollups';
import { LATE_SECONDS, STATE } from './rollups';

/** The next rollup starts at or before `ts` (it starts LATE_SECONDS before its state). */
async function rollBackTo(sql: Sql, householdId: string, ts: number): Promise<void> {
  const name = STATE.rolledUpUntil(householdId);
  const until = await getState(sql, name);
  if (until !== null && until - LATE_SECONDS > ts) await setState(sql, name, ts + LATE_SECONDS);
}

export const INGEST_FORMAT = 1;
export const MAX_INGEST_BYTES = 16_384;
export const MAX_MINUTES_PER_REQUEST = 20;
export const DEFAULT_REQUESTS_PER_MINUTE = 20;
/** The Shelly's clock may run slightly ahead. */
export const FUTURE_TOLERANCE_SECONDS = 120;
/** The script's queue lives in RAM; older minutes come from the Shelly's log (scripts/shelly-backfill.ts). */
export const MAX_AGE_SECONDS = 30 * 24 * 3600;
/** 16 kW for a minute is 267 Wh; anything far above is a broken counter. */
export const MAX_MINUTE_WH = 1000;
export const MAX_CHANNEL = 3;

const int16 = z.number().int().min(-MAX_INT16).max(MAX_INT16);
const decivolts = z.number().int().min(0).max(MAX_INT16);
const series = z.array(int16.nullable()).length(SECONDS_PER_MINUTE);

const Minute = z
  .object({
    t: z
      .number()
      .int()
      .min(0)
      .refine((t) => t % 60 === 0),
    c: z.number().int().min(0).max(MAX_CHANNEL),
    n: z.number().int().min(1).max(SECONDS_PER_MINUTE),
    e: z.number().int().min(0).max(MAX_MINUTE_WH),
    pa: int16,
    pn: int16,
    px: int16,
    va: decivolts,
    vn: decivolts,
    vx: decivolts,
    pf: z.number().int().min(-100).max(100),
    p: series.optional(),
    q: series.optional(),
    u: series.optional(),
    sx: z.number().int().min(0).max(MAX_INT16).optional(),
  })
  .refine((m) => m.pn <= m.pa && m.pa <= m.px && m.vn <= m.va && m.va <= m.vx)
  .refine(
    (m) =>
      (m.p === undefined) === (m.q === undefined) && (m.q === undefined) === (m.u === undefined),
  );

const Envelope = z.object({
  v: z.literal(INGEST_FORMAT),
  sv: z.string().min(1).max(20),
  m: z.string().min(1).max(40).optional(),
  fw: z.string().min(1).max(80).optional(),
  b: z.number().int().min(0).optional(),
  o: z.boolean().optional(),
  k: z.number().int().min(1).optional(),
  min: z.array(z.unknown()).min(1).max(MAX_MINUTES_PER_REQUEST),
});

export interface IngestLimits {
  requestsPerMinute: number;
}

export type IngestOutcome =
  | {
      ok: true;
      stored: number;
      duplicates: number;
      rejected: number;
      /** The newest minute sent, with its peak (VA, W without one): for shed.ts. */
      latest: { ts: number; channel: number; peakVa: number } | null;
      /** The order the device has still to apply (a plug or circuit). */
      command: { id: number; on: boolean } | null;
    }
  | { ok: false; status: 400 | 413; error: 'invalid_payload' | 'payload_too_large' }
  | { ok: false; status: 429; error: 'rate_limited'; retryAfter: number };

/** Highest sqrt(P² + Q²) over the seconds with both values (VA), or null. */
export function apparentMax(
  power: readonly (number | null)[],
  nonActive: readonly (number | null)[],
): number | null {
  let max: number | null = null;
  power.forEach((p, second) => {
    const q = nonActive[second];
    if (p === null || q === null || q === undefined) return;
    const va = Math.round(Math.sqrt(p * p + q * q));
    if (max === null || va > max) max = va;
  });
  return max;
}

/**
 * A plug's or circuit's minute whose active power stayed within this many watts
 * (most of their day: off, or one load running on): its per-second values say
 * nothing its minute row does not, so they are not kept and the app draws the
 * minute at its average (docs/readings-1s.md, «Tomadas e circuitos»). The
 * house's are always kept: they are what the appliances are recognised from.
 */
export const STEADY_W = 5;

/** Whether the seconds read (nulls left out) span at most STEADY_W. */
export function isSteady(power: readonly (number | null)[]): boolean {
  let min = Infinity;
  let max = -Infinity;
  for (const p of power) {
    if (p === null) continue;
    min = Math.min(min, p);
    max = Math.max(max, p);
  }
  return max - min <= STEADY_W;
}

function toReading(minute: z.infer<typeof Minute>, keepSteady: boolean): MinuteReading {
  return {
    ts: minute.t,
    channel: minute.c,
    samples: minute.n,
    energyWh: minute.e,
    powerAvgW: minute.pa,
    powerMinW: minute.pn,
    powerMaxW: minute.px,
    voltageMinDv: minute.vn,
    voltageAvgDv: minute.va,
    voltageMaxDv: minute.vx,
    pfAvgPct: minute.pf,
    apparentMaxVa: minute.p && minute.q ? apparentMax(minute.p, minute.q) : (minute.sx ?? null),
    seconds:
      minute.p && minute.q && minute.u && (keepSteady || !isSteady(minute.p))
        ? encodeSeconds({ power: minute.p, nonActive: minute.q, voltage: minute.u })
        : null,
  };
}

export async function ingest(
  sql: Sql,
  device: IngestDevice,
  body: string,
  now: number,
  limits: IngestLimits,
): Promise<IngestOutcome> {
  const window = now - (now % 60);
  const count = device.rateWindow === window ? device.rateCount + 1 : 1;
  if (count > limits.requestsPerMinute) {
    return { ok: false, status: 429, error: 'rate_limited', retryAfter: window + 60 - now };
  }
  if (new TextEncoder().encode(body).byteLength > MAX_INGEST_BYTES) {
    return { ok: false, status: 413, error: 'payload_too_large' };
  }

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false, status: 400, error: 'invalid_payload' };
  }
  const envelope = Envelope.safeParse(json);
  if (!envelope.success) return { ok: false, status: 400, error: 'invalid_payload' };

  const readings: MinuteReading[] = [];
  for (const item of envelope.data.min) {
    const minute = Minute.safeParse(item);
    if (
      minute.success &&
      minute.data.t <= now + FUTURE_TOLERANCE_SECONDS &&
      minute.data.t >= now - MAX_AGE_SECONDS
    ) {
      readings.push(toReading(minute.data, device.role === 'house'));
    }
  }

  // Remember where each minute's readings_1m insert lands in the batch.
  const statements = [];
  // Before the minutes: the minute in progress at boot must not count as "before the outage".
  const bootAt = envelope.data.b;
  if (bootAt !== undefined && bootAt <= now + FUTURE_TOLERANCE_SECONDS) {
    statements.push(bootStatement(device, bootAt));
  }
  const minuteIndexes: number[] = [];
  for (const reading of readings) {
    minuteIndexes.push(statements.length);
    statements.push(...minuteStatements(device, reading));
  }
  const newest = readings.reduce<MinuteReading | null>(
    (best, reading) => (best === null || reading.ts > best.ts ? reading : best),
    null,
  );
  if (envelope.data.k !== undefined) statements.push(ackStatement(device.id, envelope.data.k, now));
  statements.push(
    deviceSeenStatement(device.id, {
      now,
      model: envelope.data.m ?? null,
      firmware: envelope.data.fw ?? null,
      scriptVersion: envelope.data.sv,
      rateWindow: window,
      rateCount: count,
      ...(envelope.data.o !== undefined ? { relayOn: envelope.data.o } : {}),
      ...(newest ? { lastPowerW: newest.powerAvgW } : {}),
    }),
  );
  const changes = await sql.batch(statements);
  const stored = minuteIndexes.filter((index) => changes[index] === 1).length;

  const oldest = Math.min(
    ...readings.filter((_, i) => changes[minuteIndexes[i] as number] === 1).map((r) => r.ts),
  );
  if (oldest < now - LATE_SECONDS) await rollBackTo(sql, device.householdId, oldest);

  // Only plugs and circuits have a relay the app orders (the house's Shelly reads nothing more).
  const pending = device.role === 'house' ? null : await pendingCommand(sql, device.id);

  return {
    ok: true,
    stored,
    duplicates: readings.length - stored,
    rejected: envelope.data.min.length - readings.length,
    latest: newest
      ? {
          ts: newest.ts,
          channel: newest.channel,
          peakVa: newest.apparentMaxVa ?? newest.powerMaxW,
        }
      : null,
    command: pending ? { id: pending.id, on: pending.turnOn } : null,
  };
}
