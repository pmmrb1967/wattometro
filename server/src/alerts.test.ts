// SPDX-License-Identifier: AGPL-3.0-or-later
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { tariffInputSchema } from '../../src/domain/tariff';
import { memorySql } from '../test/sqlite';
import {
  checkAlerts,
  decideBackup,
  decideBudget,
  decideDatabase,
  decideEredesImport,
  decidePower,
  decideTierTrip,
  breakdownOf,
  peakText,
  decideStale,
  decideTariffReview,
  decideUnusualDay,
  houseDays,
  reminderDue,
  type AlertMessage,
} from './alerts';
import { lisbonDayLength, nextDate, startOfLisbonDay } from '../../src/lib/time';
import { UNKNOWN_INSTALLATION } from '../../src/domain/installation';
import { createApp } from './app';
import { toBase64Url } from '../../src/lib/base64url';
import type { Sql } from './db';
import { hashPassword } from './password';
import { createDevice } from './repo/devices';
import { createHousehold, setHouseholdBudget, setHouseholdInstallation } from './repo/households';
import { minuteStatements } from './repo/readings';
import { saveOmieDay } from './repo/omie';
import { QUIET_STATE, saveSubscription, type AlertChoice, type AlertOptions } from './repo/push';
import { encodeSeconds } from '../../src/lib/readings-1s';
import { saveTariff } from './repo/tariffs';
import { addRowsRead, utcDay } from './repo/usage';
import { createUser } from './repo/users';
import { recordBackup } from './repo/backup';
import { createAppliance, listAppliances } from './repo/appliances';

// 2026-10-26 18:00 UTC (18:00 in Lisbon, winter time).
const NOW = 1_793_037_600;
const ORIGIN = 'https://app.example';
const PASSWORD = 'uma password comprida';
// A device's keys (RFC 8291, Appendix A: synthetic).
const DEVICE_KEYS = {
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/telemovel';
const NO_ALERTS: AlertChoice = {
  stale: false,
  power: false,
  database: false,
  cheapHours: false,
  eredesImport: false,
  tariffReview: false,
  budget: false,
  unusualDay: false,
  backup: false,
  tierTrip: false,
  plugAppliance: false,
  plugLeftOn: false,
};
const OPTIONS = { powerPct: 120 as const, tierVa: null };

async function vapid() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
  ])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { publicKey: toBase64Url(raw), privateKey: jwk.d as string, subject: 'mailto:a@b.pt' };
}

describe('the decisions', () => {
  const device = (minutesAgo: number) => ({ name: 'Quadro', lastSeenAt: NOW - minutesAgo * 60 });

  it('says once that the Shelly went quiet, and once that it is back', () => {
    expect(decideStale(QUIET_STATE, device(5), NOW).message).toBeNull();
    const quiet = decideStale(QUIET_STATE, device(20), NOW);
    expect(quiet.message?.title).toBe('O Shelly deixou de enviar');
    expect(quiet.message?.body).toContain('desde as 17:40');
    expect(decideStale(quiet.state, device(25), NOW + 300).message).toBeNull();
    const back = decideStale(quiet.state, device(0), NOW + 600);
    expect(back.message?.title).toBe('O Shelly voltou a enviar');
    expect(back.state.active).toBe(false);
    expect(decideStale(QUIET_STATE, null, NOW).message).toBeNull();
  });

  it('announces a peak above 1.2 × the contracted power, at most once an hour', () => {
    const peaks = [
      { ts: NOW - 240, peak: 8_000 },
      { ts: NOW - 180, peak: 8_400 },
      { ts: NOW - 120, peak: 8_300 },
    ];
    // 1.2 × 6900 VA = 8280 VA.
    const first = decidePower(QUIET_STATE, peaks, 6_900, NOW);
    expect(first.messages.get(120)?.body).toBe(
      'Às 17:57 chegaste a 8,4\u00a0kVA, acima de 1,2 × a potência contratada (6,9\u00a0kVA): o contador começou a contar para cortar a luz.',
    );
    expect(first.state.checkedUntil).toBe(NOW - 60);
    // The same minutes again (looked at once more) and a new one within the hour: quiet.
    const again = decidePower(
      first.state,
      [...peaks, { ts: NOW + 60, peak: 9_000 }],
      6_900,
      NOW + 120,
    );
    expect(again.messages.size).toBe(0);
    // An hour later, a new peak is announced.
    const later = decidePower(again.state, [{ ts: NOW + 3_700, peak: 8_500 }], 6_900, NOW + 3_800);
    expect(later.messages.size).toBe(1);
    // Without a tariff there is no limit to compare with.
    expect(decidePower(QUIET_STATE, peaks, null, NOW).messages.size).toBe(0);
    expect(decidePower(QUIET_STATE, [{ ts: NOW, peak: 8_280 }], 6_900, NOW).messages.size).toBe(0);
  });

  it('tells each device about its own level: 1.0 × or 1.2 × the contracted power', () => {
    // 7000 VA: past 6900, not past 8280.
    const peaks = [{ ts: NOW - 120, peak: 7_000 }];
    const both = decidePower(QUIET_STATE, peaks, 6_900, NOW, [100, 120]);
    expect([...both.messages.keys()]).toEqual([100]);
    expect(both.messages.get(100)).toMatchObject({ title: 'Potência acima da contratada' });
    expect(both.messages.get(100)?.body).toContain('acima da potência contratada (6,9\u00a0kVA)');
    expect(decidePower(QUIET_STATE, peaks, 6_900, NOW, [120]).messages.size).toBe(0);
    const higher = decidePower(
      QUIET_STATE,
      [{ ts: NOW - 60, peak: 9_000 }],
      6_900,
      NOW,
      [100, 120],
    );
    expect([...higher.messages.keys()].sort()).toEqual([100, 120]);
  });

  it('says when another tier would have cut the power, once an hour', () => {
    const episode = (start: number, tripped: boolean) => ({
      start,
      seconds: 180,
      peakVa: 6_900,
      progressPct: tripped ? 100 : 60,
      tripped,
    });
    const first = decideTierTrip(
      QUIET_STATE,
      new Map([
        [4_600, [episode(NOW - 600, true)]],
        [5_750, [episode(NOW - 600, false)]],
      ]),
      NOW,
    );
    expect([...first.messages.keys()]).toEqual([4_600]);
    expect(first.messages.get(4_600)).toMatchObject({
      title: 'Com 4,6\u00a0kVA, a luz teria ido abaixo',
      url: '/potencia',
    });
    expect(first.messages.get(4_600)?.body).toContain(
      'Às 17:50 chegaste a 6,9\u00a0kVA durante 180 s',
    );
    expect(first.state).toMatchObject({ since: NOW - 600, sentAt: NOW, checkedUntil: NOW });
    // The same overload looked at again, and a new one within the hour: quiet.
    const again = decideTierTrip(
      first.state,
      new Map([[4_600, [episode(NOW - 600, true), episode(NOW + 60, true)]]]),
      NOW + 300,
    );
    expect(again.messages.size).toBe(0);
    expect(again.state.since).toBe(NOW + 60);
    const later = decideTierTrip(
      again.state,
      new Map([[4_600, [episode(NOW + 3_700, true)]]]),
      NOW + 3_800,
    );
    expect(later.messages.size).toBe(1);
  });

  it('warns once a UTC day past 80 % of the rows D1 may read', () => {
    expect(decideDatabase(QUIET_STATE, 3_999_999, 5_000_000, NOW).message).toBeNull();
    const warned = decideDatabase(QUIET_STATE, 4_100_000, 5_000_000, NOW);
    // Midnight UTC is midnight in Lisbon in winter.
    expect(warned.message?.body).toContain('82 %');
    expect(warned.message?.body).toContain('até às 00:00');
    expect(decideDatabase(warned.state, 4_500_000, 5_000_000, NOW + 600).message).toBeNull();
    expect(decideDatabase(warned.state, 4_100_000, 5_000_000, NOW + 86_400).message).not.toBeNull();
  });

  it('reminds of a household copy past its days, again a week later while it lasts', () => {
    const DAY = 86_400;
    const copy = (lastAt: number | null, remindDays: 0 | 7 | 15 | 30 = 15) => ({
      lastAt,
      remindDays,
    });
    // 15 days is still on time; 15 days and a second is late.
    expect(decideBackup(QUIET_STATE, copy(NOW - 15 * DAY), NOW).message).toBeNull();
    const late = decideBackup(QUIET_STATE, copy(NOW - 15 * DAY - 1), NOW);
    expect(late.message).toMatchObject({ tag: 'backup', url: '/definicoes#dados' });
    expect(late.message?.body).toContain('tem 15 dias');
    expect(late.state).toMatchObject({ active: true, since: NOW, sentAt: NOW });
    expect(decideBackup(late.state, copy(NOW - 15 * DAY - 1), NOW + 6 * DAY).message).toBeNull();
    const again = decideBackup(late.state, copy(NOW - 15 * DAY - 1), NOW + 7 * DAY);
    expect(again.message?.body).toContain('tem 22 dias');
    expect(again.state.since).toBe(NOW);
    // A new copy ends it; none at all is late too, unless the reminder is off.
    expect(decideBackup(again.state, copy(NOW + 7 * DAY), NOW + 7 * DAY).state.active).toBe(false);
    expect(decideBackup(QUIET_STATE, copy(null), NOW).message?.body).toContain(
      'Ainda não guardaste',
    );
    expect(decideBackup(QUIET_STATE, copy(null, 0), NOW).message).toBeNull();
    expect(decideBackup(QUIET_STATE, copy(NOW - 8 * DAY, 7), NOW).message).not.toBeNull();
  });
});

describe('the reminders', () => {
  // 2026-10-26 18:00 in Lisbon.
  const day = (date: string, hour = 11) => startOfLisbonDay(date) + hour * 3600;

  it('are looked at once a Lisbon day, from 10:00', () => {
    expect(reminderDue(QUIET_STATE, day('2026-10-26', 9))).toBe(false);
    expect(reminderDue(QUIET_STATE, day('2026-10-26'))).toBe(true);
    const checked = decideTariffReview(QUIET_STATE, day('2026-10-26')).state;
    expect(reminderDue(checked, day('2026-10-26', 18))).toBe(false);
    expect(reminderDue(checked, day('2026-10-27'))).toBe(true);
  });

  it('E-Redes: when the last day is over a month old, at most once a month', () => {
    expect(decideEredesImport(QUIET_STATE, null, NOW).message).toBeNull();
    expect(decideEredesImport(QUIET_STATE, '2026-10-01', NOW).message).toBeNull();
    const first = decideEredesImport(QUIET_STATE, '2026-09-20', NOW);
    expect(first.message?.body).toContain('20/09/2026');
    expect(first.message?.url).toBe('/definicoes#dados');
    expect(decideEredesImport(first.state, '2026-09-20', NOW + 20 * 86_400).message).toBeNull();
    expect(decideEredesImport(first.state, '2026-09-20', NOW + 31 * 86_400).message).not.toBeNull();
  });

  it('tariff: once in January and once in July', () => {
    expect(decideTariffReview(QUIET_STATE, day('2026-10-26')).message).toBeNull();
    const january = decideTariffReview(QUIET_STATE, day('2027-01-04'));
    expect(january.message?.title).toBe('Rever o tarifário');
    expect(decideTariffReview(january.state, day('2027-01-20')).message).toBeNull();
    expect(decideTariffReview(january.state, day('2027-07-01')).message).not.toBeNull();
  });

  it("budget: from the 7th, when the month's pace passes it, once a month", () => {
    // 10 kWh a day buys the budget; October has 31 days.
    const budget = { cents: 8000, whPerDay: 10_000 };
    // On the 10th at 00:00: 9 days. At 9 kWh a day, within; at 12, past it.
    const tenth = startOfLisbonDay('2026-10-10');
    expect(decideBudget(QUIET_STATE, budget, 9 * 9_000, tenth).message).toBeNull();
    const over = decideBudget(QUIET_STATE, budget, 9 * 12_000, tenth);
    expect(over.message?.body).toMatch(/80,00\s€/);
    expect(decideBudget(over.state, budget, 10 * 12_000, tenth + 86_400).message).toBeNull();
    // Too early in the month, and without a budget.
    expect(decideBudget(QUIET_STATE, budget, 5 * 20_000, day('2026-10-05')).message).toBeNull();
    expect(decideBudget(QUIET_STATE, null, 9 * 12_000, tenth).message).toBeNull();
    // A new month, a new reminder.
    const november = startOfLisbonDay('2026-11-10');
    expect(decideBudget(over.state, budget, 9 * 12_000, november).message).not.toBeNull();
  });
});

describe('an unusual day', () => {
  /** Every day from `from` to `to` (inclusive), ~10 kWh, a little apart from each other. */
  const usual = (from: string, to: string) => {
    const days: { date: string; wh: number }[] = [];
    for (let date = from, i = 0; date <= to; date = nextDate(date), i++) {
      days.push({ date, wh: 10_000 + (i % 3) * 200 });
    }
    return days;
  };
  // Thursday 22/10 at 11:00: yesterday was a working day.
  const now = startOfLisbonDay('2026-10-22') + 11 * 3600;

  it('tells of yesterday far above the usual, once', () => {
    const days = [...usual('2026-07-29', '2026-10-20'), { date: '2026-10-21', wh: 20_000 }];
    const first = decideUnusualDay(QUIET_STATE, days, false, now);
    expect(first.message?.title).toBe('Ontem, fora do habitual');
    // The median of the 12 working days before is 10,2 kWh: 20 is 96 % more.
    expect(first.message?.body).toMatch(/^Ontem: 96 % mais do que o habitual \(20,0\s?kWh/);
    expect(first.message?.url).toBe('/consumo#fora-do-habitual');
    expect(decideUnusualDay(first.state, days, false, now + 3600).message).toBeNull();
  });

  it('says nothing for a usual day, a day not yet in, or a house that follows the weather', () => {
    const days = usual('2026-07-29', '2026-10-21');
    expect(decideUnusualDay(QUIET_STATE, days, false, now).message).toBeNull();
    const high = [...usual('2026-07-29', '2026-10-20'), { date: '2026-10-21', wh: 20_000 }];
    expect(decideUnusualDay(QUIET_STATE, high.slice(0, -1), false, now).message).toBeNull();
    expect(decideUnusualDay(QUIET_STATE, high, true, now).message).toBeNull();
  });

  it('takes the main Shelly when the day is whole, else E-Redes', () => {
    const shelly = 'd:0';
    expect(
      houseDays([
        // E-Redes only.
        { meter: 'eredes', day: '2026-10-20', energyWh: 9_000, minutes: null, quarters: 96 },
        // Both whole: the Shelly.
        { meter: 'eredes', day: '2026-10-21', energyWh: 9_100, minutes: null, quarters: 96 },
        { meter: shelly, day: '2026-10-21', energyWh: 9_300, minutes: 1440, quarters: null },
        // The Shelly missed 2 hours: E-Redes.
        { meter: 'eredes', day: '2026-10-22', energyWh: 9_200, minutes: null, quarters: 96 },
        { meter: shelly, day: '2026-10-22', energyWh: 8_000, minutes: 1320, quarters: null },
        // A circuit (less energy) is never the house.
        { meter: 'd:1', day: '2026-10-23', energyWh: 2_000, minutes: 1440, quarters: null },
        // The day of 25 h: 1500 minutes, 96 quarter hours are whole.
        { meter: shelly, day: '2026-10-25', energyWh: 9_400, minutes: 1500, quarters: null },
        { meter: 'eredes', day: '2026-10-26', energyWh: 50, minutes: null, quarters: 2 },
      ]),
    ).toEqual([
      { date: '2026-10-20', wh: 9_000 },
      { date: '2026-10-21', wh: 9_300 },
      { date: '2026-10-22', wh: 9_200 },
      { date: '2026-10-25', wh: 9_400 },
    ]);
  });
});

describe('a Cron run', () => {
  let sql: Sql;
  let db: DatabaseSync;
  let household: string;
  let user: { id: string; householdId: string };
  let deviceId: string;
  let sent: { url: string; body: Uint8Array }[];
  let status: number;
  const fetcher = async (url: string, init: RequestInit) => {
    sent.push({ url, body: init.body as Uint8Array });
    return { status };
  };

  beforeEach(async () => {
    const memory = memorySql();
    sql = memory.sql;
    db = memory.db;
    sent = [];
    status = 201;
    household = (await createHousehold(sql, 'Casa', NOW - 86_400)).id;
    const created = await createUser(
      sql,
      {
        householdId: household,
        email: 'ana@example.pt',
        passwordHash: await hashPassword(PASSWORD, 1000),
      },
      NOW,
    );
    user = { id: created.id, householdId: household };
    deviceId = (
      await createDevice(
        sql,
        { householdId: household, name: 'Quadro', tokenHash: 'h' },
        NOW - 86_400,
      )
    ).id;
    await saveTariff(
      sql,
      household,
      tariffInputSchema.parse({
        validFrom: '2026-10-01',
        supplier: 'Teste',
        powerVa: 6900,
        option: 'tri',
        cycle: 'weekly',
        periodsMap: 'pre-2027',
        fixedPerDay: 343_600,
        energy: { peak: 250_000, full: 180_000, empty: 100_000 },
        iecPerKwh: 1_000,
        cavPerMonth: 2_850_000,
        dgegPerMonth: 70_000,
        largeFamily: false,
        energyDiscountBp: 0,
        socialEnergyPerKwh: 0,
        socialPowerPerDay: 0,
        socialFinancingPerKwh: 0,
      }),
      NOW,
    );
  });

  const seen = (ts: number) =>
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(ts, deviceId);
  const minute = async (ts: number, apparentMaxVa: number) => {
    const statements = minuteStatements(
      { id: deviceId, householdId: household },
      {
        ts,
        channel: 0,
        samples: 60,
        energyWh: 50,
        powerAvgW: 3000,
        powerMinW: 2000,
        powerMaxW: 7000,
        voltageMinDv: 2300,
        voltageAvgDv: 2310,
        voltageMaxDv: 2320,
        pfAvgPct: 95,
        apparentMaxVa,
        seconds: null,
      },
    );
    await sql.batch(statements);
  };
  const subscribe = (
    alerts: Partial<AlertChoice> = { stale: true, power: true, database: true },
    options: AlertOptions = OPTIONS,
    endpoint = ENDPOINT,
  ) =>
    saveSubscription(
      sql,
      user,
      { endpoint, ...DEVICE_KEYS, alerts: { ...NO_ALERTS, ...alerts }, options },
      NOW,
    );

  it('reads nothing more for a household nobody subscribed in', async () => {
    seen(NOW - 3_600);
    await checkAlerts(sql, household, NOW, {
      vapid: await vapid(),
      rowsReadLimit: 5_000_000,
      fetcher,
    });
    expect(sent).toHaveLength(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM alert_state').get()).toEqual({ n: 0 });
  });

  it('sends an encrypted alert for a quiet Shelly and a peak, once', async () => {
    await subscribe();
    seen(NOW - 20 * 60);
    await minute(NOW - 15 * 60, 8_500);
    // The first run looks back 20 minutes: that peak is in it.
    const config = { vapid: await vapid(), rowsReadLimit: 5_000_000, fetcher };
    await checkAlerts(sql, household, NOW, config);
    expect(sent.map((item) => item.url)).toEqual([ENDPOINT, ENDPOINT]);
    // Encrypted: the text is not in what goes to the push service.
    expect(new TextDecoder().decode(sent[0]?.body)).not.toContain('Shelly');
    await checkAlerts(sql, household, NOW + 300, config);
    expect(sent).toHaveLength(2);
  });

  it('looks only at the house: a busy plug neither hides a quiet Shelly nor makes a peak', async () => {
    await subscribe();
    seen(NOW - 20 * 60);
    const plug = await createDevice(
      sql,
      { householdId: household, name: 'Tomada', role: 'appliance', tokenHash: 'p' },
      NOW - 86_400,
    );
    db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(NOW - 30, plug.id);
    await sql.batch(
      minuteStatements(
        { id: plug.id, householdId: household },
        {
          ts: NOW - 15 * 60,
          channel: 0,
          samples: 60,
          energyWh: 50,
          powerAvgW: 3000,
          powerMinW: 3000,
          powerMaxW: 9000,
          voltageMinDv: 2300,
          voltageAvgDv: 2310,
          voltageMaxDv: 2320,
          pfAvgPct: 100,
          apparentMaxVa: 9000,
          seconds: null,
        },
      ),
    );
    await checkAlerts(sql, household, NOW, {
      vapid: await vapid(),
      rowsReadLimit: 5_000_000,
      fetcher,
    });
    // Only the quiet Shelly: the plug's 9 kVA is not the house's.
    expect(sent).toHaveLength(1);
    const states = db.prepare('SELECT kind, active FROM alert_state ORDER BY kind').all() as {
      kind: string;
      active: number;
    }[];
    expect(states.find((item) => item.kind === 'stale')?.active).toBe(1);
    expect(states.find((item) => item.kind === 'power')?.active ?? 0).toBe(0);
  });

  it('sends only the alerts a device chose', async () => {
    await subscribe({ power: true });
    seen(NOW - 20 * 60);
    await addRowsRead(sql, utcDay(NOW), 4_500_000);
    await checkAlerts(sql, household, NOW, {
      vapid: await vapid(),
      rowsReadLimit: 5_000_000,
      fetcher,
    });
    expect(sent).toHaveLength(0);
  });

  it('runs the meter curve over the seconds for the tier each device chose', async () => {
    await subscribe({ tierTrip: true }, { powerPct: 120, tierVa: 4600 });
    await subscribe({ tierTrip: true }, { powerPct: 120, tierVa: 6900 }, `${ENDPOINT}-2`);
    // Three minutes at 6900 VA: at 4,6 kVA (x 1,2 = 5520) the meter cuts after 50 / 0,3, about 167 s.
    const second = (power: number) => Array.from({ length: 60 }, () => power);
    for (let index = 0; index < 3; index++) {
      const ts = NOW - 10 * 60 + index * 60;
      await sql.batch(
        minuteStatements(
          { id: deviceId, householdId: household },
          {
            ts,
            channel: 0,
            samples: 60,
            energyWh: 115,
            powerAvgW: 6900,
            powerMinW: 6900,
            powerMaxW: 6900,
            voltageMinDv: 2300,
            voltageAvgDv: 2300,
            voltageMaxDv: 2300,
            pfAvgPct: 100,
            apparentMaxVa: 6900,
            seconds: encodeSeconds({
              power: second(6900),
              nonActive: second(0),
              voltage: second(2300),
            }),
          },
        ),
      );
    }
    // A minute without its seconds is not taken as 60 s at its peak.
    await minute(NOW - 3 * 60, 9_000);
    const config = { vapid: await vapid(), rowsReadLimit: 5_000_000, fetcher };
    await checkAlerts(sql, household, NOW, config);
    expect(sent.map((item) => item.url)).toEqual([ENDPOINT]);
    await checkAlerts(sql, household, NOW + 300, config);
    expect(sent).toHaveLength(1);
  });

  it('says what was on at the peak, and what to switch off', async () => {
    await createAppliance(
      sql,
      household,
      {
        label: 'Forno',
        powerW: 2500,
        statesW: [2500],
        pulsing: false,
        minDurationS: null,
        maxDurationS: null,
        heats: null,
        periodS: null,
      },
      NOW,
    );
    // 2 kW of house; the oven from 25 minutes ago; 3 kW of something from 17:48:30.
    const watts = (ts: number) =>
      2000 + (ts >= NOW - 25 * 60 ? 2500 : 0) + (ts >= NOW - 690 ? 3000 : 0);
    for (let ts = NOW - 30 * 60; ts < NOW - 5 * 60; ts += 60) {
      const power = Array.from({ length: 60 }, (_, second) => watts(ts + second));
      await sql.batch(
        minuteStatements(
          { id: deviceId, householdId: household },
          {
            ts,
            channel: 0,
            samples: 60,
            energyWh: 100,
            powerAvgW: Math.max(...power),
            powerMinW: Math.min(...power),
            powerMaxW: Math.max(...power),
            voltageMinDv: 2300,
            voltageAvgDv: 2300,
            voltageMaxDv: 2300,
            pfAvgPct: 100,
            apparentMaxVa: Math.max(...power),
            seconds: encodeSeconds({
              power,
              nonActive: power.map(() => 0),
              voltage: power.map(() => 2300),
            }),
          },
        ),
      );
    }
    const peak = { meter: { deviceId, channel: 0 }, from: NOW - 720, to: NOW - 660, limitVa: 6900 };
    const breakdown = await breakdownOf(
      sql,
      household,
      peak,
      await listAppliances(sql, household),
      NOW,
    );
    expect(breakdown?.ts).toBe(NOW - 690);
    expect(breakdown && peakText(breakdown, 6900)).toBe(
      'Nesse segundo estava ligado, provavelmente: algo de 3,00 kW ligado às 17:48, Forno 2,50 kW; o resto da casa, 2,00 kW. Desligar Forno baixava para cerca de 5 kVA, abaixo de 6,9 kVA.',
    );
    // Without the seconds, nothing to add.
    expect(await breakdownOf(sql, household, { ...peak, meter: null }, [], NOW)).toBeNull();
  });

  it("sends tomorrow's cheap hours once, to the devices that asked", async () => {
    await subscribe({ cheapHours: true });
    // 27/10 starts at 00:00 in Madrid: 26/10 23:00 in Lisbon.
    const prices = Array.from({ length: 96 }, (_, i) => (i >= 56 && i < 68 ? 1000 : 10000));
    await saveOmieDay(sql, { date: '2026-10-27', step: 900, prices }, NOW + 5 * 3600, NOW);
    const config = { vapid: await vapid(), rowsReadLimit: 5_000_000, fetcher };
    await checkAlerts(sql, household, NOW, config);
    await checkAlerts(sql, household, NOW + 300, config);
    expect(sent).toHaveLength(1);
  });

  it('reminds of the budget once, reading the month only once a day', async () => {
    await subscribe({ budget: true });
    await setHouseholdBudget(sql, household, { cents: 5000, whPerDay: 500 }, NOW);
    // 26/10 at 18:00: 20 kWh in 25,75 days is past 0,5 kWh a day.
    db.prepare(
      `INSERT INTO daily (household_id, meter, day, source, minutes, energy_wh)
       VALUES (?, ?, '2026-10-20', 'shelly', 1440, 20000)`,
    ).run(household, `${deviceId}:0`);
    const config = { vapid: await vapid(), rowsReadLimit: 5_000_000, fetcher };
    await checkAlerts(sql, household, NOW, config);
    await checkAlerts(sql, household, NOW + 300, config);
    expect(sent).toHaveLength(1);
    expect(db.prepare(`SELECT checked_until FROM alert_state WHERE kind = 'budget'`).get()).toEqual(
      {
        checked_until: startOfLisbonDay('2026-10-26'),
      },
    );
  });

  it('tells of an unusual yesterday, only when the house does not follow the weather', async () => {
    await subscribe({ unusualDay: true });
    // Every day from 01/08 to Sunday 25/10 (the day of 25 h), whole; 25/10 at 20 kWh.
    const insert = db.prepare(
      `INSERT INTO daily (household_id, meter, day, source, minutes, energy_wh)
       VALUES (?, ?, ?, 'shelly', ?, ?)`,
    );
    for (let date = '2026-08-01', i = 0; date <= '2026-10-25'; date = nextDate(date), i++) {
      const wh = date === '2026-10-25' ? 20_000 : 10_000 + (i % 3) * 200;
      insert.run(household, `${deviceId}:0`, date, lisbonDayLength(date) / 60, wh);
    }
    const config = { vapid: await vapid(), rowsReadLimit: 5_000_000, fetcher };
    // Nothing said about the installation: the weather may matter, no alert.
    await checkAlerts(sql, household, NOW, config);
    expect(sent).toHaveLength(0);
    // Gas heating, no air conditioning: the next morning's look tells of it, once.
    await setHouseholdInstallation(
      sql,
      household,
      { ...UNKNOWN_INSTALLATION, heating: ['gas-boiler'], airConditioning: false },
      NOW,
    );
    db.prepare(`DELETE FROM alert_state WHERE kind = 'unusualDay'`).run();
    await checkAlerts(sql, household, NOW, config);
    await checkAlerts(sql, household, NOW + 300, config);
    expect(sent).toHaveLength(1);
  });

  it('reminds of a late household copy, once a day at most', async () => {
    await subscribe({ backup: true });
    const config = { vapid: await vapid(), rowsReadLimit: 5_000_000, fetcher };
    // No copy recorded: told, and not again the same day.
    await checkAlerts(sql, household, NOW, config);
    await checkAlerts(sql, household, NOW + 300, config);
    expect(sent).toHaveLength(1);
    // A copy the next morning (POST /v1/backup/done): quiet again.
    const tomorrow = startOfLisbonDay('2026-10-27') + 11 * 3600;
    await recordBackup(sql, household, tomorrow - 60);
    await checkAlerts(sql, household, tomorrow, config);
    expect(sent).toHaveLength(1);
    expect(db.prepare(`SELECT active FROM alert_state WHERE kind = 'backup'`).get()).toEqual({
      active: 0,
    });
  });

  it('forgets a device the push service says is gone', async () => {
    await subscribe();
    seen(NOW - 20 * 60);
    status = 410;
    await checkAlerts(sql, household, NOW, {
      vapid: await vapid(),
      rowsReadLimit: 5_000_000,
      fetcher,
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get()).toEqual({ n: 0 });
  });
});

describe('/v1/push', () => {
  let app: ReturnType<typeof createApp>;
  let cookie: string;
  let pushed: AlertMessage[];

  beforeEach(async () => {
    const memory = memorySql();
    const household = (await createHousehold(memory.sql, 'Casa', NOW)).id;
    for (const email of ['ana@example.pt', 'rui@example.pt']) {
      await createUser(
        memory.sql,
        { householdId: household, email, passwordHash: await hashPassword(PASSWORD, 1000) },
        NOW,
      );
    }
    pushed = [];
    app = createApp({
      sql: memory.sql,
      sessionSecret: 's'.repeat(32),
      allowedOrigins: [],
      now: () => NOW,
      vapid: await vapid(),
      pushFetcher: async () => {
        pushed.push({ title: '', body: '', tag: 'test', url: '' });
        return { status: 201 };
      },
    });
    cookie = await signIn();
  });

  async function signIn(email = 'ana@example.pt') {
    const response = await app.request(`${ORIGIN}/v1/auth/login`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    return `__Host-wm_session=${/__Host-wm_session=([^;]+)/.exec(response.headers.get('Set-Cookie') ?? '')?.[1]}`;
  }

  const call = (method: string, path: string, body?: unknown, as = cookie) =>
    app.request(`${ORIGIN}${path}`, {
      method,
      headers: { Origin: ORIGIN, Cookie: as, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const find = (as = cookie) =>
    call('GET', `/v1/push/subscription?endpoint=${encodeURIComponent(ENDPOINT)}`, undefined, as);
  const alerts = { ...NO_ALERTS, stale: true, database: true, cheapHours: true, budget: true };

  it('gives the public key, keeps the subscription and sends a test', async () => {
    expect(
      ((await (await call('GET', '/v1/push/key')).json()) as { publicKey: string }).publicKey,
    ).toMatch(/^B[\w-]{86}$/);
    expect((await find()).status).toBe(404);
    const saved = await call('PUT', '/v1/push/subscription', {
      endpoint: ENDPOINT,
      keys: DEVICE_KEYS,
      alerts,
    });
    expect(saved.status).toBe(204);
    expect(await (await find()).json()).toEqual({ alerts, options: OPTIONS });
    // Another user does not see it.
    expect((await find(await signIn('rui@example.pt'))).status).toBe(404);
    expect((await call('POST', '/v1/push/test', { endpoint: ENDPOINT })).status).toBe(204);
    expect(pushed).toHaveLength(1);
    expect((await call('DELETE', '/v1/push/subscription', { endpoint: ENDPOINT })).status).toBe(
      204,
    );
    expect((await find()).status).toBe(404);
  });

  it('leaves the cheap hours off for an app cached before them', async () => {
    const older = { stale: true, power: false, database: true };
    await call('PUT', '/v1/push/subscription', {
      endpoint: ENDPOINT,
      keys: DEVICE_KEYS,
      alerts: older,
    });
    expect(await (await find()).json()).toEqual({
      alerts: { ...NO_ALERTS, ...older },
      options: OPTIONS,
    });
  });

  it('keeps the power options, a tier from the list only', async () => {
    const put = (options: unknown) =>
      call('PUT', '/v1/push/subscription', {
        endpoint: ENDPOINT,
        keys: DEVICE_KEYS,
        alerts,
        options,
      });
    expect((await put({ powerPct: 100, tierVa: 4600 })).status).toBe(204);
    expect(await (await find()).json()).toMatchObject({ options: { powerPct: 100, tierVa: 4600 } });
    expect((await put({ powerPct: 110, tierVa: 4600 })).status).toBe(400);
    expect((await put({ powerPct: 120, tierVa: 5000 })).status).toBe(400);
  });

  it("keeps the household's budget, and removes it", async () => {
    expect(await (await call('GET', '/v1/household/budget')).json()).toEqual({ budget: null });
    const budget = { cents: 8000, whPerDay: 9_500 };
    expect((await call('PUT', '/v1/household/budget', { budget })).status).toBe(204);
    expect(await (await call('GET', '/v1/household/budget')).json()).toEqual({ budget });
    expect((await call('PUT', '/v1/household/budget', { budget: { cents: -1 } })).status).toBe(400);
    expect((await call('PUT', '/v1/household/budget', { budget: null })).status).toBe(204);
    expect(await (await call('GET', '/v1/household/budget')).json()).toEqual({ budget: null });
  });

  it('refuses an endpoint that is not a push service', async () => {
    const response = await call('PUT', '/v1/push/subscription', {
      endpoint: 'https://example.com/hook',
      keys: DEVICE_KEYS,
      alerts,
    });
    expect(response.status).toBe(400);
  });
});

describe('migration 0032', () => {
  it('keeps subscriptions and states, the backup alert off, and takes its kind', () => {
    const db = new DatabaseSync(':memory:');
    const folder = join(__dirname, '..', 'migrations');
    const files = readdirSync(folder)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    const run = (name: string) => db.exec(readFileSync(join(folder, name), 'utf8'));
    for (const name of files.filter((name) => name < '0032')) run(name);
    db.exec(`INSERT INTO households (id, name, created_at) VALUES ('h', 'Casa', 0);
      INSERT INTO users (id, household_id, email, password_hash, created_at)
        VALUES ('u', 'h', 'a@b.pt', 'x', 0);
      INSERT INTO push_subscriptions (endpoint, household_id, user_id, p256dh, auth,
          alert_database, created_at)
        VALUES ('https://push.example/1', 'h', 'u', 'k', 'a', 1, 0);
      INSERT INTO alert_state (household_id, kind, since) VALUES ('h', 'unusualDay', 7);`);
    run(files.find((name) => name.startsWith('0032')) as string);
    expect(db.prepare('SELECT kind, since FROM alert_state').all()).toEqual([
      { kind: 'unusualDay', since: 7 },
    ]);
    expect(db.prepare('SELECT alert_database, alert_backup FROM push_subscriptions').get()).toEqual(
      { alert_database: 1, alert_backup: 0 },
    );
    db.exec(`INSERT INTO alert_state (household_id, kind) VALUES ('h', 'backup')`);
    expect(() =>
      db.exec(`INSERT INTO alert_state (household_id, kind) VALUES ('h', 'nonsense')`),
    ).toThrow();
  });
});

describe('migration 0034', () => {
  it('keeps subscriptions and states, the power at 120 %, and takes the tierTrip kind', () => {
    const db = new DatabaseSync(':memory:');
    const folder = join(__dirname, '..', 'migrations');
    const files = readdirSync(folder)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    const run = (name: string) => db.exec(readFileSync(join(folder, name), 'utf8'));
    for (const name of files.filter((name) => name < '0034')) run(name);
    db.exec(`INSERT INTO households (id, name, created_at) VALUES ('h', 'Casa', 0);
      INSERT INTO users (id, household_id, email, password_hash, created_at)
        VALUES ('u', 'h', 'a@b.pt', 'x', 0);
      INSERT INTO push_subscriptions (endpoint, household_id, user_id, p256dh, auth, created_at)
        VALUES ('https://push.example/1', 'h', 'u', 'k', 'a', 0);
      INSERT INTO alert_state (household_id, kind, since) VALUES ('h', 'power', 7);`);
    run(files.find((name) => name.startsWith('0034')) as string);
    expect(db.prepare('SELECT kind, since FROM alert_state').all()).toEqual([
      { kind: 'power', since: 7 },
    ]);
    expect(
      db
        .prepare('SELECT alert_power_pct, alert_tier_trip, alert_tier_va FROM push_subscriptions')
        .get(),
    ).toEqual({ alert_power_pct: 120, alert_tier_trip: 0, alert_tier_va: null });
    db.exec(`INSERT INTO alert_state (household_id, kind) VALUES ('h', 'tierTrip')`);
    expect(() => db.exec(`UPDATE push_subscriptions SET alert_power_pct = 110`)).toThrow();
  });
});
