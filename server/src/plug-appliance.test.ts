// SPDX-License-Identifier: AGPL-3.0-or-later
/** Another appliance on a plug (migration 0037): the association, the Cron's check, dismissing. */
import { beforeEach, describe, expect, it } from 'vitest';
import { memorySql } from '../test/sqlite';
import { createApp } from './app';
import type { Sql } from './db';
import { hashPassword } from './password';
import { checkPlugAppliances } from './plug-appliance';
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

interface Listed {
  id: string;
  applianceLabels: string[] | null;
  other: { since: number; powerW: number } | null;
}

const listed = async () =>
  ((await (await asUser('GET', '/v1/devices')).json()) as { devices: Listed[] }).devices;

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
  for (const [label, powerW] of [
    ['Aquecedor 1R', 615],
    ['Aquecedor 2R', 1440],
  ] as const) {
    const response = await asUser('POST', '/v1/appliances', {
      label,
      powerW,
      statesW: [powerW],
      pulsing: false,
    });
    expect(response.status).toBe(201);
  }
});

async function heaterPlug() {
  const response = await asUser('POST', '/v1/devices', { name: 'Quarto', role: 'appliance' });
  const created = (await response.json()) as { device: { id: string }; token: string };
  const put = await asUser('PUT', `/v1/devices/${created.device.id}`, {
    name: 'Quarto',
    role: 'appliance',
    applianceLabels: ['Aquecedor 1R', 'Aquecedor 2R', 'Aquecedor 2R'],
  });
  expect(put.status).toBe(204);
  return created;
}

describe('the appliance on a plug', () => {
  it('keeps what the user said is plugged in, without repeats, and null for several', async () => {
    const plug = await heaterPlug();
    expect((await listed())[0]).toMatchObject({
      applianceLabels: ['Aquecedor 1R', 'Aquecedor 2R'],
      other: null,
    });
    await asUser('PUT', `/v1/devices/${plug.device.id}`, {
      name: 'Quarto',
      role: 'appliance',
      applianceLabels: [],
    });
    expect((await listed())[0]?.applianceLabels).toBeNull();
  });

  it('warns once when a use fits none of its appliances, and forgets it when the heater is back', async () => {
    const plug = await heaterPlug();
    await send(plug.token, MINUTE, [1440, 1440, 1440, 0, 0, 2010, 2010, 2010, 2010]);
    // The heater's minutes first, its own; the airfryer's run last, of another power.
    clock = MINUTE + 9 * 60 + 30;
    const messages = await checkPlugAppliances(sql, household, clock);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ title: 'Outro aparelho na tomada Quarto?', url: '/' });
    expect(messages[0]?.body).toContain('Aquecedor 1R ou Aquecedor 2R');
    expect((await listed())[0]?.other).toEqual({ since: MINUTE + 5 * 60, powerW: 2010 });
    // Five minutes later, the same use: not told again.
    clock += 300;
    expect(await checkPlugAppliances(sql, household, clock)).toEqual([]);

    await send(plug.token, MINUTE + 15 * 60, [620, 620, 620]);
    clock = MINUTE + 18 * 60 + 30;
    expect(await checkPlugAppliances(sql, household, clock)).toEqual([]);
    expect((await listed())[0]?.other).toBeNull();
  });

  it('is not told again once dismissed, and only this household can dismiss it', async () => {
    const plug = await heaterPlug();
    await send(plug.token, MINUTE, [2010, 2010, 2010]);
    clock = MINUTE + 3 * 60 + 30;
    expect(await checkPlugAppliances(sql, household, clock)).toHaveLength(1);
    const other = await signIn('rui@example.pt');
    const path = `/v1/devices/${plug.device.id}/other/dismiss`;
    expect((await asUser('POST', path, undefined, other)).status).toBe(404);
    expect((await asUser('POST', path)).status).toBe(204);
    expect((await listed())[0]?.other).toBeNull();
    clock += 300;
    expect(await checkPlugAppliances(sql, household, clock)).toEqual([]);
    expect((await listed())[0]?.other).toBeNull();
  });

  it('never looks at a plug used by several appliances', async () => {
    const response = await asUser('POST', '/v1/devices', { name: 'Cozinha', role: 'appliance' });
    const plug = (await response.json()) as { token: string };
    await send(plug.token, MINUTE, [2010, 2010, 2010]);
    clock = MINUTE + 3 * 60 + 30;
    expect(await checkPlugAppliances(sql, household, clock)).toEqual([]);
  });
});
