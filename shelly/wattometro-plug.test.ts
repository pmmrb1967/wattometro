// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Runs shelly/wattometro-plug.js in Node against a simulated Shelly plug and
 * the real server (SQLite in memory). The plug's answers follow the Shelly Plug
 * M Gen3 read on 2026-12-06 (docs/shelly.md, "Tomadas"): Switch.GetStatus with
 * apower (W), voltage (V), current (A) and aenergy.total (Wh), the total moving
 * every second in steps of ~0.416 Wh.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { createContext, runInContext } from 'node:vm';
import { beforeEach, describe, expect, it } from 'vitest';
import { embedConfig } from '../scripts/shelly/embed';
import { memorySql } from '../server/test/sqlite';
import { createApp } from '../server/src/app';
import { hashDeviceToken } from '../server/src/auth';
import { createDevice } from '../server/src/repo/devices';
import type { Sql } from '../server/src/db';
import { createHousehold } from '../server/src/repo/households';
import { orderSwitch } from '../server/src/repo/switches';
import { decodeSeconds } from '../src/lib/readings-1s';

const SOURCE = readFileSync(join(__dirname, 'wattometro-plug.js'), 'utf8');
const URL = 'https://app.example/v1/ingest';
const TOKEN = 'wm1_plug-token';
const START = 1_792_000_000 - (1_792_000_000 % 60) + 50; // 10 s before a minute starts
/** The plug's energy counter moves in steps of this many Wh (measured 2026-12-06). */
const STEP_WH = 0.416;

type Callback = (result: unknown, errorCode: number, errorMessage: string) => void;

interface Request {
  url: string;
  body: string;
  headers: Record<string, string>;
}

class FakePlug {
  clock = START;
  /** Wh measured so far, with decimals; reported in whole steps, as the plug does. */
  counter = 187.992;
  /** Watts at a given epoch second. */
  power: (clock: number) => number = () => 1450;
  voltage = 228.5;
  /** V × I over P: 1 / power factor (above 1 for a motor). */
  apparentRatio = 1 / 1.0025;
  online = true;
  /** The relay; off, the plug draws nothing. */
  output = true;
  /** Switch.Set calls, in order. */
  switched: boolean[] = [];
  kvs: Record<string, string> = { wattometro_url: URL, wattometro_token: TOKEN };
  source = SOURCE;
  requests: Request[] = [];
  logs: string[] = [];
  private tick: (() => void) | null = null;
  private pending: Promise<void> = Promise.resolve();

  private readonly app: ReturnType<typeof createApp>;

  constructor(app: ReturnType<typeof createApp>) {
    this.app = app;
  }

  private status() {
    const p = this.output ? this.power(this.clock) : 0;
    return {
      id: 0,
      output: this.output,
      apower: p,
      voltage: this.voltage,
      // A resistive load: on the real plug V × I came out 0.2–0.3 % below P
      // (2026-12-06, the heater), so the non-active power is 0.
      current: Math.round(((p * this.apparentRatio) / this.voltage) * 1000) / 1000,
      aenergy: {
        total: Math.floor(this.counter / STEP_WH) * STEP_WH,
        by_minute: [0, 0, 0],
        minute_ts: this.clock - (this.clock % 60),
      },
    };
  }

  run() {
    const shelly = {
      getDeviceInfo: () => ({ model: 'S3PL-30110EU', ver: '2.2.0' }),
      getCurrentScriptId: () => 1,
      getComponentStatus: (type: string, id?: number) => {
        if (type === 'sys') return { unixtime: this.clock, uptime: 100 };
        if (type === 'switch' && id === 0) return this.status();
        if (type === 'script') return { id: 1, mem_free: 20_000 };
        return null;
      },
      call: (method: string, params: Record<string, unknown>, callback: Callback) => {
        if (method === 'Switch.Set') {
          this.output = Boolean(params.on);
          this.switched.push(this.output);
          callback({ was_on: !this.output }, 0, '');
          return;
        }
        if (method === 'KVS.Set') {
          this.kvs[String(params.key)] = String(params.value);
          return;
        }
        if (method === 'KVS.Get') {
          const value = this.kvs[String(params.key)];
          if (value === undefined) callback(null, -105, 'not found');
          else callback({ value, etag: 'e' }, 0, '');
          return;
        }
        if (method !== 'HTTP.Request') throw new Error(`unexpected ${method}`);
        const request = params as unknown as Request;
        this.requests.push(request);
        this.pending = this.online
          ? Promise.resolve(
              this.app.request(request.url, {
                method: 'POST',
                headers: request.headers,
                body: request.body,
              }),
            ).then(async (response) =>
              callback({ code: response.status, body: await response.text() }, 0, ''),
            )
          : Promise.resolve().then(() => callback(null, -1, 'offline'));
      },
    };
    runInContext(
      this.source,
      createContext({
        Shelly: shelly,
        Timer: {
          set: (_period: number, _repeat: boolean, callback: () => void) => {
            this.tick = callback;
            return 1;
          },
        },
        print: (...parts: unknown[]) => this.logs.push(parts.join(' ')),
      }),
    );
  }

  /** Lets `seconds` pass, one timer tick per second; the energy follows the power. */
  async advance(seconds: number) {
    for (let i = 0; i < seconds; i++) {
      this.tick?.();
      await this.pending;
      this.counter += (this.output ? this.power(this.clock) : 0) / 3600;
      this.clock += 1;
    }
  }
}

let db: DatabaseSync;
let sql: Sql;
let householdId: string;
let deviceId: string;
let plug: FakePlug;

beforeEach(async () => {
  const memory = memorySql();
  db = memory.db;
  const app = createApp({
    sql: memory.sql,
    sessionSecret: 's'.repeat(32),
    allowedOrigins: [],
    now: () => plug.clock,
  });
  const home = await createHousehold(memory.sql, 'Casa', START);
  sql = memory.sql;
  householdId = home.id;
  deviceId = (
    await createDevice(
      memory.sql,
      {
        householdId: home.id,
        name: 'Aquecedor',
        role: 'appliance',
        tokenHash: await hashDeviceToken(TOKEN),
      },
      START,
    )
  ).id;
  plug = new FakePlug(app);
});

interface Row {
  ts: number;
  energy_wh: number;
  apparent_max_va: number | null;
  pf_avg_pct: number;
}

const minutes = () => db.prepare('SELECT * FROM readings_1m ORDER BY ts').all() as unknown as Row[];

describe('the plug script', () => {
  it('sends each minute with its energy, power, voltage and per-second values', async () => {
    // A load that moves (±10 W): its seconds are sent; a steady one's are not (below).
    plug.power = (clock) => (clock % 2 === 0 ? 1440 : 1460);
    plug.run();
    await plug.advance(10 + 3 * 60 + 10);
    const stored = minutes();
    // The minute it started in is partial; the three whole ones follow.
    expect(stored.map((row) => row.ts - stored[0]!.ts)).toEqual([0, 60, 120, 180]);
    for (const row of stored.slice(1)) {
      expect(row).toMatchObject({
        channel: 0,
        samples: 60,
        power_avg_w: 1450,
        power_min_w: 1440,
        power_max_w: 1460,
        voltage_avg_dv: 2285,
        pf_avg_pct: 100,
      });
      // 1450 W for a minute is 24.2 Wh, counted in whole Wh by the total's floor.
      expect(row.energy_wh).toBeGreaterThanOrEqual(23);
      expect(row.energy_wh).toBeLessThanOrEqual(25);
    }
    const whole = stored.slice(1).reduce((sum, row) => sum + row.energy_wh, 0);
    expect(Math.abs(whole - (3 * 1450) / 60)).toBeLessThanOrEqual(1);
    const seconds = db
      .prepare('SELECT data FROM readings_1s ORDER BY ts LIMIT 1 OFFSET 1')
      .get() as {
      data: Uint8Array;
    };
    const decoded = decodeSeconds(new Uint8Array(seconds.data));
    expect(decoded.power.every((p) => p === 1440 || p === 1460)).toBe(true);
    expect(decoded.voltage.every((u) => u === 2285)).toBe(true);
    // Purely resistive: no non-active power.
    expect(decoded.nonActive.every((q) => q === 0)).toBe(true);
    const sent = JSON.parse(plug.requests[0]!.body) as Record<string, unknown>;
    expect(sent).toMatchObject({ v: 1, sv: 'plug-0.3.0', m: 'S3PL-30110EU', fw: '2.2.0' });
    // No boot time: an outage is the panel's Shelly to tell.
    expect(sent.b).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM outages').get()).toEqual({ n: 0 });
  });

  it('sends the minute aggregate only when told so, with its apparent peak', async () => {
    plug.kvs.wattometro_seconds = 'false';
    plug.run();
    await plug.advance(10 + 2 * 60 + 10);
    expect(minutes().length).toBeGreaterThanOrEqual(2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM readings_1s').get()).toEqual({ n: 0 });
    // V × I below P: the active peak stands in.
    expect(minutes().every((row) => row.apparent_max_va === 1450)).toBe(true);
  });

  it('takes the choice written into the uploaded copy when KVS lacks it', async () => {
    plug.kvs = {};
    plug.source = embedConfig(SOURCE, { url: URL, token: TOKEN, seconds: false });
    plug.run();
    await plug.advance(10 + 60 + 10);
    expect(minutes().length).toBeGreaterThanOrEqual(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM readings_1s').get()).toEqual({ n: 0 });
  });

  it('keeps the minutes while offline and sends them when back', async () => {
    plug.run();
    plug.online = false;
    await plug.advance(10 + 5 * 60);
    expect(minutes()).toHaveLength(0);
    plug.online = true;
    await plug.advance(6 * 60);
    const stored = minutes();
    const ts = stored.map((row) => row.ts);
    // Every minute from the first, none lost, none twice.
    expect(ts).toEqual(ts.map((_, i) => ts[0]! + 60 * i));
    expect(stored.length).toBeGreaterThanOrEqual(10);
  });

  it('gives a motor its non-active power from V × I', async () => {
    // About 300 W at a power factor of 0.6: 500 VA, so 400 var (4/3 of P).
    plug.power = (clock) => (clock % 2 === 0 ? 290 : 310);
    plug.apparentRatio = 1 / 0.6;
    plug.run();
    await plug.advance(10 + 60 + 10);
    const row = db.prepare('SELECT data FROM readings_1s ORDER BY ts DESC LIMIT 1').get() as {
      data: Uint8Array;
    };
    const { power, nonActive } = decodeSeconds(new Uint8Array(row.data));
    nonActive.forEach((q, second) => {
      expect(Math.abs(q! - (power[second]! * 4) / 3)).toBeLessThanOrEqual(2);
    });
    expect(minutes().at(-1)?.pf_avg_pct).toBe(60);
  });

  it('sends a steady minute without its seconds, with its apparent peak', async () => {
    plug.run();
    await plug.advance(10 + 3 * 60 + 10);
    expect(minutes().length).toBeGreaterThanOrEqual(3);
    expect(db.prepare('SELECT COUNT(*) AS n FROM readings_1s').get()).toEqual({ n: 0 });
    expect(plug.requests.every((request) => !request.body.includes('"p":'))).toBe(true);
    expect(minutes().every((row) => row.apparent_max_va === 1450)).toBe(true);
  });

  it('holds idle minutes and sends them together, every 5 minutes', async () => {
    plug.power = () => 0;
    plug.run();
    await plug.advance(10 + 16 * 60);
    // The first minute goes at once (the server learns the relay), then one request per 5.
    expect(plug.requests.length).toBeLessThanOrEqual(4);
    const ts = minutes().map((row) => row.ts);
    expect(ts.length).toBeGreaterThanOrEqual(11);
    expect(ts).toEqual(ts.map((_, i) => ts[0]! + 60 * i));
  });

  it('sends at once when a load starts, with the idle minutes before it', async () => {
    const loadFrom = START + 10 + 3 * 60;
    plug.power = (clock) => (clock >= loadFrom ? 1450 : 0);
    plug.run();
    await plug.advance(10 + 3 * 60);
    const before = plug.requests.length;
    // The minute the load started in closes, and goes with those waiting.
    await plug.advance(60 + 5);
    expect(plug.requests.length).toBe(before + 1);
    const ts = minutes().map((row) => row.ts);
    expect(ts).toEqual(ts.map((_, i) => ts[0]! + 60 * i));
    expect(minutes().at(-1)).toMatchObject({ power_max_w: 1450 });
  });

  it('counts nothing while the plug draws nothing', async () => {
    plug.power = () => 0;
    plug.run();
    await plug.advance(10 + 6 * 60 + 10);
    expect(minutes().length).toBeGreaterThan(0);
    for (const row of minutes()) {
      expect(row).toMatchObject({ energy_wh: 0, power_max_w: 0, pf_avg_pct: 100 });
    }
  });

  it('says whether the relay is on, and applies each order of the app once', async () => {
    plug.run();
    await plug.advance(10 + 60 + 5);
    const sent = () => JSON.parse(plug.requests.at(-1)!.body) as { o?: boolean; k?: number };
    expect(sent()).toMatchObject({ sv: 'plug-0.3.0', o: true });
    expect(sent().k).toBeUndefined();

    await orderSwitch(sql, householdId, deviceId, { turnOn: false, source: 'user' }, plug.clock);
    // The order comes with the answer to the next minute, and is applied at once.
    await plug.advance(60);
    expect(plug.switched).toEqual([false]);
    expect(plug.kvs.wattometro_cmd).toBe('1');
    await plug.advance(60);
    expect(sent()).toMatchObject({ o: false, k: 1 });
    expect(db.prepare('SELECT done_at FROM device_commands').get()).toEqual({
      done_at: expect.any(Number),
    });

    // Switched on at the plug itself: the old order is not applied again.
    plug.output = true;
    await plug.advance(120);
    expect(plug.switched).toEqual([false]);
    expect(sent()).toMatchObject({ o: true, k: 1 });
  });

  it('remembers the last order it applied across a restart', async () => {
    plug.kvs.wattometro_cmd = '3';
    plug.run();
    await plug.advance(10 + 60 + 5);
    expect(JSON.parse(plug.requests.at(-1)!.body)).toMatchObject({ k: 3 });
  });
});
