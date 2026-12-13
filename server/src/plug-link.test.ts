// SPDX-License-Identifier: AGPL-3.0-or-later
/** The plugs' fast channel (migration 0041): its token, the plug's socket, orders at once. */
import { beforeEach, describe, expect, it } from 'vitest';
import { memorySql } from '../test/sqlite';
import { createApp } from './app';
import type { Sql } from './db';
import { hashPassword } from './password';
import type { LinkResult, PlugLink } from './plug-link/link';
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

let link: { result: LinkResult; calls: unknown[][] };
const fakeLink: PlugLink = {
  connect(householdId, deviceId) {
    link.calls.push(['connect', householdId, deviceId]);
    return Promise.resolve(new Response('upgraded', { status: 200 }));
  },
  switch(householdId, deviceId, on) {
    link.calls.push(['switch', householdId, deviceId, on]);
    return Promise.resolve(link.result);
  },
};

async function setUp(withLink = true) {
  sql = memorySql().sql;
  clock = MINUTE;
  link = { result: 'done', calls: [] };
  app = createApp({
    sql,
    sessionSecret: 's'.repeat(32),
    allowedOrigins: [],
    now: () => clock,
    ...(withLink ? { plugLink: fakeLink } : {}),
  });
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
}

beforeEach(() => setUp());

async function device(name: string, role: 'house' | 'appliance') {
  const response = await asUser('POST', '/v1/devices', { name, role });
  return (await response.json()) as { device: { id: string }; token: string };
}

const linkToken = async (id: string, who = cookie) =>
  asUser('POST', `/v1/devices/${id}/link-token`, undefined, who);

const socket = (token: string, upgrade = true) =>
  app.request(`${ORIGIN}/v1/plugs/link?token=${encodeURIComponent(token)}`, {
    headers: upgrade ? { Upgrade: 'websocket' } : {},
  });

const listed = async () =>
  (
    (await (await asUser('GET', '/v1/devices')).json()) as {
      devices: { id: string; relayOn: boolean | null; command: { doneAt: number | null } | null }[];
    }
  ).devices;

describe('the fast channel token', () => {
  it('is made for a plug of the household, shown once, and replaces the old one', async () => {
    const plug = await device('Quarto', 'appliance');
    expect((await listed())[0]).toMatchObject({ id: plug.device.id });
    const first = await linkToken(plug.device.id);
    expect(first.status).toBe(201);
    const { token } = (await first.json()) as { token: string };
    expect(token).toMatch(/^\S{20,}$/);
    expect(token).not.toBe(plug.token);
    const { token: second } = (await (await linkToken(plug.device.id)).json()) as { token: string };
    expect((await socket(token)).status).toBe(403);
    expect((await socket(second)).status).toBe(200);
    expect(link.calls).toEqual([['connect', household, plug.device.id]]);
    const { devices } = (await (await asUser('GET', '/v1/devices')).json()) as {
      devices: { hasLink: boolean }[];
    };
    expect(devices.map((item) => item.hasLink)).toEqual([true]);
  });

  it("is refused for the house's Shelly and for another household's plug", async () => {
    const house = await device('Quadro', 'house');
    expect((await linkToken(house.device.id)).status).toBe(404);
    const plug = await device('Quarto', 'appliance');
    const other = await signIn('rui@example.pt');
    expect((await linkToken(plug.device.id, other)).status).toBe(404);
  });

  it('opens no socket with the ingest token, an unknown one, or without an upgrade', async () => {
    const plug = await device('Quarto', 'appliance');
    const { token } = (await (await linkToken(plug.device.id)).json()) as { token: string };
    expect((await socket(plug.token)).status).toBe(403);
    expect((await socket('x'.repeat(300))).status).toBe(403);
    expect((await socket(token, false)).status).toBe(426);
    await asUser('DELETE', `/v1/devices/${plug.device.id}`);
    expect((await socket(token)).status).toBe(403);
    expect(link.calls).toEqual([]);
  });

  it('answers 503 where there is no channel', async () => {
    await setUp(false);
    const plug = await device('Quarto', 'appliance');
    const { token } = (await (await linkToken(plug.device.id)).json()) as { token: string };
    expect((await socket(token)).status).toBe(503);
  });
});

describe('an order over the fast channel', () => {
  it('is done at once when the plug switched: not sent again with its minute', async () => {
    const plug = await device('Quarto', 'appliance');
    const response = await asUser('POST', `/v1/devices/${plug.device.id}/switch`, { on: false });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ done: true });
    expect(link.calls).toEqual([['switch', household, plug.device.id, false]]);
    const [listedPlug] = await listed();
    expect(listedPlug).toMatchObject({ relayOn: false, command: { doneAt: clock } });
    await send(plug.token, clock, [0]);
    const answer = await app.request(`${ORIGIN}/v1/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${plug.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ v: 1, sv: 'plug-0.3.0', min: [] }),
    });
    expect(await answer.json()).not.toHaveProperty('cmd');
  });

  it('waits for the next minute when the channel is down', async () => {
    link.result = 'offline';
    const plug = await device('Quarto', 'appliance');
    const response = await asUser('POST', `/v1/devices/${plug.device.id}/switch`, { on: true });
    expect(response.status).toBe(202);
    const [listedPlug] = await listed();
    expect(listedPlug).toMatchObject({ relayOn: null, command: { doneAt: null } });
  });
});
