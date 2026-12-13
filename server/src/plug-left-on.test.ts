// SPDX-License-Identifier: AGPL-3.0-or-later
/** An appliance left on (migration 0039): the time chosen, the Cron's check, told once. */
import { beforeEach, describe, expect, it } from 'vitest';
import { memorySql } from '../test/sqlite';
import { createApp } from './app';
import type { Sql } from './db';
import { hashPassword } from './password';
import { checkPlugsLeftOn } from './plug-left-on';
import { createHousehold } from './repo/households';
import { createUser } from './repo/users';

const ORIGIN = 'https://app.example';
const PASSWORD = 'uma password comprida';
const MINUTE = 1_792_000_000 - (1_792_000_000 % 60);

let app: ReturnType<typeof createApp>;
let sql: Sql;
let clock: number;
let household: string;
let cookie: string;

const asUser = (method: string, path: string, body?: unknown, who = cookie) =>
  app.request(`${ORIGIN}${path}`, {
    method,
    headers: { Origin: ORIGIN, Cookie: who, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

async function signIn(email: string): Promise<string> {
  const response = await app.request(`${ORIGIN}/v1/auth/login`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const value = /__Host-wm_session=([^;]+)/.exec(response.headers.get('Set-Cookie') ?? '')?.[1];
  if (!value) throw new Error('no session cookie');
  return `__Host-wm_session=${value}`;
}

/** Sends one minute per value (W, steady over the minute) from `from`. */
async function send(token: string, from: number, watts: number[]) {
  // The server takes no minute from its future: its clock is at the last one's end.
  clock = Math.max(clock, from + 60 * watts.length);
  const min = watts.map((pa, index) => ({
    t: from + 60 * index,
    c: 0,
    n: 60,
    e: Math.round(pa / 60),
    pa,
    pn: pa,
    px: pa,
    va: 2300,
    vn: 2300,
    vx: 2300,
    pf: 99,
    sx: pa,
  }));
  const response = await app.request(`${ORIGIN}/v1/ingest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ v: 1, sv: 'plug-0.3.0', min }),
  });
  expect(response.status).toBe(200);
}

const listed = async () =>
  (
    (await (await asUser('GET', '/v1/devices')).json()) as {
      devices: { id: string; leftOnAfterMin: number | null }[];
    }
  ).devices;

beforeEach(async () => {
  const memory = memorySql();
  sql = memory.sql;
  clock = MINUTE;
  app = createApp({ sql, sessionSecret: 's'.repeat(32), allowedOrigins: [], now: () => clock });
  for (const [email, home] of [
    ['ana@example.pt', 'Casa'],
    ['rui@example.pt', 'Outra'],
  ] as const) {
    const householdId = (await createHousehold(sql, home, clock)).id;
    if (home === 'Casa') household = householdId;
    await createUser(
      sql,
      { householdId, email, passwordHash: await hashPassword(PASSWORD, 1000) },
      clock,
    );
  }
  cookie = await signIn('ana@example.pt');
});

async function plug(leftOnAfterMin: number | null) {
  const response = await asUser('POST', '/v1/devices', { name: 'Quarto', role: 'appliance' });
  const created = (await response.json()) as { device: { id: string }; token: string };
  const put = await asUser('PUT', `/v1/devices/${created.device.id}`, {
    name: 'Quarto',
    role: 'appliance',
    leftOnAfterMin,
  });
  expect(put.status).toBe(204);
  return created;
}

/** The Cron every 5 minutes, the plug sending its minutes in between. */
async function run(token: string, watts: number[]) {
  const told: { at: number; title: string; body: string }[] = [];
  for (let at = 5; at <= watts.length; at += 5) {
    await send(token, MINUTE + (at - 5) * 60, watts.slice(at - 5, at));
    for (const message of await checkPlugsLeftOn(sql, household, MINUTE + at * 60 + 30)) {
      told.push({ at, title: message.title, body: message.body });
    }
  }
  return told;
}

describe('an appliance left on', () => {
  it('keeps the time chosen, within its limits, and null for never', async () => {
    const created = await plug(120);
    expect((await listed())[0]?.leftOnAfterMin).toBe(120);
    for (const wrong of [5, 2000, 1.5]) {
      const put = await asUser('PUT', `/v1/devices/${created.device.id}`, {
        name: 'Quarto',
        leftOnAfterMin: wrong,
      });
      expect(put.status).toBe(400);
    }
    // Renamed without it: kept.
    await asUser('PUT', `/v1/devices/${created.device.id}`, { name: 'Quarto PB' });
    expect((await listed())[0]?.leftOnAfterMin).toBe(120);
    await asUser('PUT', `/v1/devices/${created.device.id}`, {
      name: 'Quarto',
      leftOnAfterMin: null,
    });
    expect((await listed())[0]?.leftOnAfterMin).toBeNull();
  });

  it('tells once a plug has drawn power for the time chosen, with what is on it', async () => {
    const { token, device } = await plug(30);
    const said = await asUser('PUT', `/v1/devices/${device.id}/plugged`, { label: 'Aquecedor' });
    expect(said.status).toBe(204);
    const told = await run(token, Array<number>(60).fill(1400));
    expect(told).toHaveLength(1);
    expect(told[0]!.at).toBe(30);
    expect(told[0]!.title).toBe('Aquecedor ligado há 30 min');
    expect(told[0]!.body).toContain('Na tomada Quarto');
    expect(told[0]!.body).toMatch(/1,40\skW/);
  });

  it('says nothing for a plug without a time, or a short use', async () => {
    const quiet = await plug(null);
    expect(await run(quiet.token, Array<number>(60).fill(1400))).toEqual([]);
    const short = await plug(60);
    expect(
      await run(short.token, [...Array<number>(40).fill(1400), ...Array<number>(20).fill(0)]),
    ).toEqual([]);
  });
});
