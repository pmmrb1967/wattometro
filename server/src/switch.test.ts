// SPDX-License-Identifier: AGPL-3.0-or-later
/** Switching plugs (migration 0036): the user's orders, the answer to ingest and shed.ts. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { tariffInputSchema } from '../../src/domain/tariff';
import { formatKva } from '../../src/lib/units';
import { memorySql } from '../test/sqlite';
import { shedMessage } from './alerts';
import { createApp } from './app';
import type { Sql } from './db';
import { hashPassword } from './password';
import { createHousehold } from './repo/households';
import { autoCommandsToTell, markNotified, type SwitchCommand } from './repo/switches';
import type { SheddablePlug } from './repo/switches';
import { saveTariff } from './repo/tariffs';
import { createUser } from './repo/users';
import { decideShed, MIN_OFF_SECONDS } from './shed';

const ORIGIN = 'https://app.example';
const PASSWORD = 'uma password comprida';
const MINUTE = 1_792_000_000 - (1_792_000_000 % 60);
/** 6,9 kVA × 1,2. */
const LIMIT = 8280;

let app: ReturnType<typeof createApp>;
let sql: Sql;
let db: DatabaseSync;
let clock: number;
let household: string;

beforeEach(async () => {
  const memory = memorySql();
  sql = memory.sql;
  db = memory.db;
  clock = MINUTE + 75;
  app = createApp({
    sql,
    sessionSecret: 's'.repeat(32),
    allowedOrigins: [],
    now: () => clock,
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
  await saveTariff(
    sql,
    household,
    tariffInputSchema.parse({
      validFrom: '2026-01-01',
      supplier: 'Teste',
      powerVa: 6900,
      option: 'simple',
      cycle: 'daily',
      periodsMap: 'pre-2027',
      fixedPerDay: 343_600,
      energy: { simple: 180_000 },
      iecPerKwh: 1_000,
      cavPerMonth: 2_850_000,
      dgegPerMonth: 70_000,
      largeFamily: false,
      energyDiscountBp: 0,
      socialEnergyPerKwh: 0,
      socialPowerPerDay: 0,
      socialFinancingPerKwh: 0,
    }),
    clock,
  );
});

async function signIn(email = 'ana@example.pt'): Promise<string> {
  const response = await app.request(`${ORIGIN}/v1/auth/login`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const value = /__Host-wm_session=([^;]+)/.exec(response.headers.get('Set-Cookie') ?? '')?.[1];
  if (!value) throw new Error('no session cookie');
  return `__Host-wm_session=${value}`;
}

const asUser = (cookie: string, method: string, path: string, body?: unknown) =>
  app.request(`${ORIGIN}${path}`, {
    method,
    headers: { Origin: ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

async function register(cookie: string, name: string, role = 'appliance') {
  const response = await asUser(cookie, 'POST', '/v1/devices', { name, role });
  expect(response.status).toBe(201);
  return (await response.json()) as { device: { id: string }; token: string };
}

/** A minute without per-second values: `pa` W on average, `sx` VA at its peak. */
const minute = (t: number, pa: number, sx = pa) => ({
  t,
  c: 0,
  n: 60,
  e: Math.round(pa / 60),
  pa,
  pn: pa,
  px: Math.min(sx, pa),
  va: 2300,
  vn: 2300,
  vx: 2300,
  pf: 99,
  sx,
});

const send = async (token: string, minutes: unknown[], extra: Record<string, unknown> = {}) => {
  const response = await app.request(`${ORIGIN}/v1/ingest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ v: 1, sv: 'plug-0.2.0', min: minutes, ...extra }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { cmd?: { id: number; on: boolean } };
};

interface Listed {
  id: string;
  canShed: boolean;
  keepOn: boolean;
  keepOnNote: string | null;
  relayOn: boolean | null;
  lastPowerW: number | null;
  command: { on: boolean; source: string; createdAt: number; doneAt: number | null } | null;
}

const listed = async (cookie: string) =>
  ((await (await asUser(cookie, 'GET', '/v1/devices')).json()) as { devices: Listed[] }).devices;

describe('migration 0036', () => {
  it('leaves every device unswitchable and unshed until said otherwise', () => {
    const memory = new DatabaseSync(':memory:');
    const folder = join(__dirname, '..', 'migrations');
    const files = readdirSync(folder)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    const run = (name: string) => memory.exec(readFileSync(join(folder, name), 'utf8'));
    for (const name of files.filter((name) => name < '0036')) run(name);
    memory.exec(`INSERT INTO households (id, name, created_at) VALUES ('h', 'Casa', 0);
      INSERT INTO devices (id, household_id, name, token_hash, created_at)
        VALUES ('d', 'h', 'Tomada', 'x', 0);`);
    run(files.find((name) => name.startsWith('0036')) as string);
    expect(
      memory.prepare('SELECT can_shed, keep_on, keep_on_note, relay_on FROM devices').get(),
    ).toEqual({ can_shed: 0, keep_on: 0, keep_on_note: null, relay_on: null });
    expect(() => memory.exec('UPDATE devices SET can_shed = 2')).toThrow();
    expect(() =>
      memory.exec(`INSERT INTO device_commands (device_id, household_id, id, turn_on, source,
        created_at) VALUES ('d', 'h', 1, 0, 'robot', 0)`),
    ).toThrow();
  });
});

describe('the switch of a plug', () => {
  it('lists how each device may be switched', async () => {
    const cookie = await signIn();
    const { device } = await register(cookie, 'Aquecedor');
    expect(await listed(cookie)).toEqual([
      expect.objectContaining({
        id: device.id,
        canShed: false,
        keepOn: false,
        keepOnNote: null,
        relayOn: null,
        lastPowerW: null,
        command: null,
      }),
    ]);
  });

  it('keeps an appliance not to interrupt out of the automatic cut', async () => {
    const cookie = await signIn();
    const { device } = await register(cookie, 'Arca');
    const put = (body: Record<string, unknown>) =>
      asUser(cookie, 'PUT', `/v1/devices/${device.id}`, { name: 'Arca', ...body });
    expect((await put({ canShed: true })).status).toBe(204);
    expect((await listed(cookie))[0]).toMatchObject({ canShed: true, keepOn: false });
    // Not to interrupt: never shed, whatever else is sent.
    await put({ keepOn: true, keepOnNote: '  arca congeladora ', canShed: true });
    expect((await listed(cookie))[0]).toMatchObject({
      canShed: false,
      keepOn: true,
      keepOnNote: 'arca congeladora',
    });
    // The name alone changes nothing else.
    await put({});
    expect((await listed(cookie))[0]).toMatchObject({
      keepOn: true,
      keepOnNote: 'arca congeladora',
    });
    await put({ keepOn: false, keepOnNote: '' });
    expect((await listed(cookie))[0]).toMatchObject({ keepOn: false, keepOnNote: null });
    expect((await put({ keepOnNote: 'x'.repeat(81) })).status).toBe(400);
  });

  it('sends the order with the answer until the plug applied it', async () => {
    const cookie = await signIn();
    const { device, token } = await register(cookie, 'Aquecedor');
    // An old script: no relay, no order.
    expect((await send(token, [minute(MINUTE, 1500)])).cmd).toBeUndefined();
    expect((await listed(cookie))[0]).toMatchObject({ relayOn: null, lastPowerW: 1500 });

    expect(
      (await asUser(cookie, 'POST', `/v1/devices/${device.id}/switch`, { on: false })).status,
    ).toBe(202);
    expect((await listed(cookie))[0]?.command).toEqual({
      on: false,
      source: 'user',
      createdAt: clock,
      doneAt: null,
    });
    clock += 60;
    const first = await send(token, [minute(MINUTE + 60, 1500)], { o: true });
    expect(first.cmd).toEqual({ id: 1, on: false });
    // Sent again until applied.
    expect((await send(token, [minute(MINUTE + 60, 1500)], { o: true })).cmd).toEqual(first.cmd);
    clock += 60;
    expect((await send(token, [minute(MINUTE + 120, 0)], { o: false, k: 1 })).cmd).toBeUndefined();
    expect((await listed(cookie))[0]).toMatchObject({
      relayOn: false,
      lastPowerW: 0,
      command: { on: false, doneAt: clock },
    });
    // The next order has the next id.
    await asUser(cookie, 'POST', `/v1/devices/${device.id}/switch`, { on: true });
    expect((await send(token, [minute(MINUTE + 180, 0)], { o: false, k: 1 })).cmd).toEqual({
      id: 2,
      on: true,
    });
  });

  it('switches only plugs and circuits of the household', async () => {
    const cookie = await signIn();
    const house = await register(cookie, 'Quadro', 'house');
    const plug = await register(cookie, 'Aquecedor');
    const order = (who: string, id: string, body: unknown = { on: false }) =>
      asUser(who, 'POST', `/v1/devices/${id}/switch`, body);
    expect((await order(cookie, house.device.id)).status).toBe(404);
    expect((await order(await signIn('rui@example.pt'), plug.device.id)).status).toBe(404);
    expect((await order(cookie, plug.device.id, { on: 'no' })).status).toBe(400);
    expect((await order(cookie, 'nada')).status).toBe(404);
    const foreign = await app.request(`${ORIGIN}/v1/devices/${plug.device.id}/switch`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', Cookie: cookie },
      body: JSON.stringify({ on: false }),
    });
    expect(foreign.status).toBe(403);
    expect(db.prepare('SELECT COUNT(*) AS n FROM device_commands').get()).toEqual({ n: 0 });
  });
});

describe('shedding near the cut', () => {
  let cookie: string;
  let house: string;
  let heater: { id: string; token: string };
  let kitchen: { id: string; token: string };

  beforeEach(async () => {
    cookie = await signIn();
    house = (await register(cookie, 'Quadro', 'house')).token;
    const a = await register(cookie, 'Aquecedor');
    const b = await register(cookie, 'Cozinha');
    heater = { id: a.device.id, token: a.token };
    kitchen = { id: b.device.id, token: b.token };
    await asUser(cookie, 'PUT', `/v1/devices/${heater.id}`, { name: 'Aquecedor', canShed: true });
    await send(heater.token, [minute(MINUTE, 1500)], { o: true });
    await send(kitchen.token, [minute(MINUTE, 2000)], { o: true });
  });

  const command = (id: string) =>
    db
      .prepare(
        'SELECT id, turn_on, source, peak_va, shed_w FROM device_commands WHERE device_id = ?',
      )
      .get(id);

  it('cuts the sheddable plug when the house passes k × the contracted power', async () => {
    await send(house, [minute(MINUTE, 7000, LIMIT)]);
    expect(command(heater.id)).toBeUndefined();
    await send(house, [minute(MINUTE + 60, 7500, 9000)]);
    expect(command(heater.id)).toEqual({
      id: 1,
      turn_on: 0,
      source: 'auto',
      peak_va: 9000,
      shed_w: 1500,
    });
    // The kitchen was not marked: never cut by the app.
    expect(command(kitchen.id)).toBeUndefined();
    expect((await send(heater.token, [minute(MINUTE + 60, 1500)], { o: true })).cmd).toEqual({
      id: 1,
      on: false,
    });
  });

  it('switches it back on only when it fits, MIN_OFF_SECONDS later', async () => {
    await send(house, [minute(MINUTE, 7500, 9000)]);
    clock += 60;
    await send(heater.token, [minute(MINUTE + 60, 0)], { o: false, k: 1 });
    // Room, but too soon.
    await send(house, [minute(MINUTE + 60, 5000, 5500)]);
    expect(command(heater.id)).toMatchObject({ id: 1, turn_on: 0 });
    clock = MINUTE + MIN_OFF_SECONDS + 75;
    // Still too close: 6 000 + 1 500 > 0,9 × 8 280.
    await send(house, [minute(clock - 75, 5500, 6000)]);
    expect(command(heater.id)).toMatchObject({ id: 1, turn_on: 0 });
    clock += 6 * 60;
    for (let back = 5; back >= 0; back--) {
      await send(house, [minute(clock - 75 - back * 60, 3000, 4000)]);
    }
    expect(command(heater.id)).toMatchObject({ id: 2, turn_on: 1, source: 'auto' });
  });

  it('never switches back what the user switched off', async () => {
    await send(house, [minute(MINUTE, 7500, 9000)]);
    await send(heater.token, [minute(MINUTE + 60, 0)], { o: false, k: 1 });
    await asUser(cookie, 'POST', `/v1/devices/${heater.id}/switch`, { on: false });
    clock = MINUTE + 3600;
    await send(house, [minute(clock - 75, 1000, 1200)]);
    expect(command(heater.id)).toMatchObject({ id: 2, turn_on: 0, source: 'user' });
  });

  it('says what it did once, through the power alert', async () => {
    await send(house, [minute(MINUTE, 7500, 9000)]);
    const told = await autoCommandsToTell(sql, household, clock - 3600);
    expect(told.map((item) => item.name)).toEqual(['Aquecedor']);
    expect(shedMessage(told[0] as SwitchCommand & { name: string }, 6900)).toMatchObject({
      title: 'Desliguei Aquecedor',
      tag: `shed-${heater.id}`,
    });
    expect(shedMessage(told[0] as SwitchCommand & { name: string }, 6900).body).toContain(
      `${formatKva(9000)}, acima de ${formatKva(LIMIT)}`,
    );
    await markNotified(sql, heater.id, 1, clock);
    expect(await autoCommandsToTell(sql, household, clock - 3600)).toEqual([]);
  });
});

describe('decideShed', () => {
  const plug = (id: string, powerW: number, extra: Partial<SheddablePlug> = {}): SheddablePlug => ({
    id,
    name: id,
    relayOn: true,
    powerW,
    command: null,
    ...extra,
  });
  const NOW = 1_000_000;

  it('cuts the largest first, only as many as it takes', () => {
    const plugs = [plug('a', 500), plug('b', 2000), plug('c', 1200)];
    // 9 500 − 2 000 = 7 500 ≤ 8 280.
    expect(decideShed(9500, null, LIMIT, plugs, NOW).off.map((p) => p.id)).toEqual(['b']);
    // 11 000 − 2 000 − 1 200 = 7 800.
    expect(decideShed(11_000, null, LIMIT, plugs, NOW).off.map((p) => p.id)).toEqual(['b', 'c']);
    // Not enough with all of them: all of them.
    expect(decideShed(20_000, null, LIMIT, plugs, NOW).off).toHaveLength(3);
  });

  it('leaves out what is off, idle, unknown or already ordered', () => {
    const order: SwitchCommand = {
      deviceId: 'd',
      id: 1,
      turnOn: false,
      source: 'user',
      createdAt: NOW,
      doneAt: null,
      peakVa: null,
      shedW: null,
      notifiedAt: null,
    };
    const plugs = [
      plug('off', 2000, { relayOn: false }),
      plug('idle', 10),
      plug('old script', 2000, { relayOn: null }),
      plug('ordered', 2000, { command: order }),
    ];
    expect(decideShed(9500, null, LIMIT, plugs, NOW).off).toEqual([]);
  });
});
