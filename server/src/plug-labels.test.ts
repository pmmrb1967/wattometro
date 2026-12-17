// SPDX-License-Identifier: AGPL-3.0-or-later
/** What was on each plug, and when (migration 0038, routes/plug-labels.ts). */
import { beforeEach, describe, expect, it } from 'vitest';
import type { PlugLabel } from '../../src/domain/plug-labels';
import { memorySql } from '../test/sqlite';
import { createApp } from './app';
import { hashPassword } from './password';
import { createHousehold } from './repo/households';
import { createUser } from './repo/users';

const ORIGIN = 'https://app.example';
const PASSWORD = 'uma password comprida';
const T0 = 1_792_000_000;

let app: ReturnType<typeof createApp>;
let clock: number;
let cookie: string;
let other: string;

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

async function device(role: string, who = cookie): Promise<string> {
  const response = await asUser('POST', '/v1/devices', { name: role, role }, who);
  return ((await response.json()) as { device: { id: string } }).device.id;
}

const labels = async (from = T0 - 86_400, to = T0 + 86_400) =>
  (
    (await (await asUser('GET', `/v1/plug-labels?from=${from}&to=${to}`)).json()) as {
      labels: PlugLabel[];
    }
  ).labels;

beforeEach(async () => {
  const { sql } = memorySql();
  clock = T0;
  app = createApp({ sql, sessionSecret: 's'.repeat(32), allowedOrigins: [], now: () => clock });
  for (const [email, home] of [
    ['ana@example.pt', 'Casa'],
    ['rui@example.pt', 'Outra'],
  ] as const) {
    const householdId = (await createHousehold(sql, home, clock)).id;
    await createUser(
      sql,
      { householdId, email, passwordHash: await hashPassword(PASSWORD, 1000) },
      clock,
    );
  }
  cookie = await signIn('ana@example.pt');
  other = await signIn('rui@example.pt');
});

const equipmentNames = async () =>
  (
    (await (await asUser('GET', '/v1/equipment')).json()) as { items: { name: string }[] }
  ).items.map((item) => item.name);

describe('what is said on a plug joins the equipment', () => {
  it('adds a name the register does not have, once, whatever the case', async () => {
    const plug = await device('appliance');
    await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: ' Pizza Maker ' });
    await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: 'pizza maker' });
    await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: null });
    await asUser('POST', `/v1/devices/${plug}/uses`, {
      start: T0 - 600,
      end: T0 - 300,
      label: 'Chaleira',
    });
    expect((await equipmentNames()).sort()).toEqual(['Chaleira', 'Pizza Maker']);
  });

  it('links the appliances already of that name', async () => {
    const descriptor = {
      powerW: 1194,
      statesW: [1139],
      pulsing: false,
      minDurationS: 428,
      maxDurationS: 1714,
      heats: null,
    };
    await asUser('POST', '/v1/appliances', { label: 'pizza maker', ...descriptor });
    const plug = await device('appliance');
    await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: 'Pizza Maker' });
    const { appliances } = (await (await asUser('GET', '/v1/appliances')).json()) as {
      appliances: { label: string; equipmentId: string | null }[];
    };
    expect(appliances).toHaveLength(1);
    expect(appliances[0]!.equipmentId).not.toBeNull();
    expect(appliances[0]!.label).toBe('Pizza Maker');
  });

  it('adds nothing for a plug not of the household', async () => {
    const plug = await device('appliance', other);
    await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: 'Pizza Maker' });
    expect(await equipmentNames()).toEqual([]);
  });
});

describe('what is plugged in', () => {
  it('keeps what was on the plug and until when', async () => {
    const plug = await device('appliance');
    expect(
      (await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: 'Tostadeira' })).status,
    ).toBe(204);
    clock += 600;
    expect(
      (await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: ' Batedeira ' })).status,
    ).toBe(204);
    clock += 600;
    expect((await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: null })).status).toBe(204);
    expect(
      (await labels()).map(({ label, start, end, kind }) => ({ label, start, end, kind })),
    ).toEqual([
      { label: 'Tostadeira', start: T0, end: T0 + 600, kind: 'plugged' },
      { label: 'Batedeira', start: T0 + 600, end: T0 + 1200, kind: 'plugged' },
    ]);
  });

  it('replaces what was said in the same second', async () => {
    const plug = await device('appliance');
    await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: 'Tostadeira' });
    await asUser('PUT', `/v1/devices/${plug}/plugged`, { label: 'Torradeira' });
    expect((await labels()).map(({ label, end }) => ({ label, end }))).toEqual([
      { label: 'Torradeira', end: null },
    ]);
  });

  it("refuses the house's Shelly and another household's plug", async () => {
    const house = await device('house');
    const theirs = await device('appliance', other);
    expect((await asUser('PUT', `/v1/devices/${house}/plugged`, { label: 'X' })).status).toBe(404);
    expect((await asUser('PUT', `/v1/devices/${theirs}/plugged`, { label: 'X' })).status).toBe(404);
    expect((await asUser('PUT', `/v1/devices/${house}/plugged`, { label: '' })).status).toBe(400);
  });
});

describe('naming a use afterwards', () => {
  it('names one use, replaces a name it overlaps, and deletes it', async () => {
    const plug = await device('appliance');
    const use = { start: T0 - 900, end: T0 - 600, label: 'Tostadeira' };
    const first = await asUser('POST', `/v1/devices/${plug}/uses`, use);
    expect(first.status).toBe(201);
    await asUser('POST', `/v1/devices/${plug}/uses`, {
      ...use,
      start: T0 - 800,
      label: 'Grelhador',
    });
    const kept = await labels();
    expect(kept.map(({ label, kind }) => ({ label, kind }))).toEqual([
      { label: 'Grelhador', kind: 'use' },
    ]);
    expect(
      (await asUser('DELETE', `/v1/plug-labels/${kept[0]!.id}`, undefined, other)).status,
    ).toBe(404);
    expect((await asUser('DELETE', `/v1/plug-labels/${kept[0]!.id}`)).status).toBe(204);
    expect(await labels()).toEqual([]);
  });

  it('refuses a use in the future, longer than a day or the wrong way round', async () => {
    const plug = await device('appliance');
    const post = (start: number, end: number) =>
      asUser('POST', `/v1/devices/${plug}/uses`, { start, end, label: 'X' });
    expect((await post(T0 + 60, T0 + 120)).status).toBe(400);
    expect((await post(T0 - 90_000, T0)).status).toBe(400);
    expect((await post(T0 - 60, T0 - 120)).status).toBe(400);
  });

  it('keeps how the use looked, and lists the latest uses so named', async () => {
    const plug = await device('appliance');
    const theirs = await device('appliance', other);
    const signature = { powerW: 1392, peakW: 1422, periodS: null };
    const first = await asUser('POST', `/v1/devices/${plug}/uses`, {
      start: T0 - 900,
      end: T0 - 600,
      label: 'Airfryer',
      signature,
    });
    expect(((await first.json()) as { label: PlugLabel }).label.signature).toEqual(signature);
    await asUser('POST', `/v1/devices/${plug}/uses`, {
      start: T0 - 300,
      end: T0 - 200,
      label: 'Sem assinatura',
    });
    await asUser(
      'POST',
      `/v1/devices/${theirs}/uses`,
      { start: T0 - 300, end: T0 - 200, label: 'Deles', signature },
      other,
    );
    expect((await labels()).map((label) => label.signature)).toEqual([signature, null]);
    const known = (await (await asUser('GET', '/v1/plug-uses/known')).json()) as {
      labels: PlugLabel[];
    };
    expect(known.labels.map(({ label, signature: look }) => ({ label, look }))).toEqual([
      { label: 'Airfryer', look: signature },
    ]);
    const wrong = { start: T0 - 100, end: T0 - 50, label: 'X' };
    expect(
      (
        await asUser('POST', `/v1/devices/${plug}/uses`, {
          ...wrong,
          signature: { powerW: -1, peakW: 10, periodS: null },
        })
      ).status,
    ).toBe(400);
  });

  it("lists only the household's labels", async () => {
    const theirs = await device('appliance', other);
    await asUser('PUT', `/v1/devices/${theirs}/plugged`, { label: 'Deles' }, other);
    expect(await labels()).toEqual([]);
  });
});
