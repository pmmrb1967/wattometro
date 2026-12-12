// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import {
  alsoFits,
  applianceTotals,
  classify,
  confusable,
  describeCycle,
  describeGroup,
  durationRange,
  fitsAppliance,
  separateDurations,
  groupAppliance,
  nameAppliance,
  seriesEnergyWh,
  type Appliance,
} from './appliances';
import { pairCycles } from './cycles';
import { detectEvents } from './events';
import { mergePulses } from './periodic';
import { MISSING, type SecondsSeries } from './series';
import { buildGroup, groupCycles, splitByAppliance } from './summary';

const START = 1_790_000_000;

function series(power: number[]): SecondsSeries {
  return {
    start: START,
    power: Int32Array.from(power),
    nonActive: Int32Array.from(power.map(() => 50)),
    voltage: Int32Array.from(power.map(() => 2300)),
  };
}

const flat = (seconds: number, watts: number) => Array.from({ length: seconds }, () => watts);
const pulses = (count: number, on: number, off: number, watts: number, base: number) =>
  Array.from({ length: count }, () => [...flat(on, base + watts), ...flat(off, base)]).flat();
const cyclesOf = (power: number[]) => mergePulses(pairCycles(detectEvents(series(power))));

const appliance = (
  id: string,
  label: string,
  powerW: number,
  extra: Partial<Appliance> = {},
): Appliance => ({
  id,
  label,
  powerW,
  statesW: [powerW],
  pulsing: false,
  minDurationS: null,
  maxDurationS: null,
  heats: null,
  ...extra,
});

describe('classify', () => {
  it('puts first the appliance whose rhythm fits, then those of unknown rhythm', () => {
    // Real: the airfryer (2084 W, every 60 s) at 2150 W was taken for the hob (2158 W, every 44 s).
    const airfryerUse = cyclesOf([
      ...flat(60, 160),
      ...pulses(10, 30, 30, 2150, 160),
      ...flat(90, 160),
    ]);
    const hobUse = cyclesOf([...flat(60, 160), ...pulses(10, 14, 30, 2150, 160), ...flat(60, 160)]);
    const airfryer = appliance('a', 'Airfryer', 2084, { pulsing: true, periodS: 60 });
    const hob = appliance('h', 'Fogão', 2158, { pulsing: true });
    expect(classify(airfryerUse, [airfryer, hob]).get(airfryerUse[0]!.start)?.label).toBe(
      'Airfryer',
    );
    expect(classify(hobUse, [airfryer, hob]).get(hobUse[0]!.start)?.label).toBe('Fogão');
    // Neither rhythm fits (two plates at once): the closest power, as without rhythms.
    const both = { ...hob, periodS: 44 };
    const mixed = [{ ...hobUse[0]!, pulses: { ...hobUse[0]!.pulses!, periodS: 23 } }];
    expect(classify(mixed, [airfryer, both]).get(mixed[0]!.start)?.label).toBe('Fogão');
  });

  it('lets a rhythm only promote: a blurred one does not hand the use to an appliance without one', () => {
    // The hob has learnt 44 s, the airfryer nothing; two plates at once read 22 s.
    const hobUse = cyclesOf([...flat(60, 160), ...pulses(10, 14, 30, 2250, 160), ...flat(60, 160)]);
    const blurred = [{ ...hobUse[0]!, pulses: { ...hobUse[0]!.pulses!, periodS: 22 } }];
    const hob = appliance('h', 'Fogão', 2250, { pulsing: true, periodS: 44 });
    const airfryer = appliance('a', 'Airfryer', 2160, { pulsing: true });
    expect(classify(blurred, [hob, airfryer]).get(blurred[0]!.start)?.label).toBe('Fogão');
  });

  it('learns no rhythm from a group whose uses pulse to different rhythms', () => {
    const cycles = cyclesOf([
      ...flat(60, 160),
      ...pulses(10, 14, 30, 2150, 160),
      ...flat(400, 160),
      ...pulses(10, 30, 30, 2150, 160),
      ...flat(90, 160),
    ]);
    const [group] = groupCycles(cycles);
    expect(group!.cycles).toHaveLength(2);
    expect(describeGroup(group!).periodS).toBeNull();
  });

  it('names the cycles that fit, the closest power winning', () => {
    // Fridge 100 W (twice), kettle 2000 W, water heater 1800 W, something of 600 W.
    const cycles = cyclesOf([
      ...flat(30, 160),
      ...flat(300, 260),
      ...flat(300, 160),
      ...flat(120, 2160),
      ...flat(60, 160),
      ...flat(300, 260),
      ...flat(60, 160),
      ...flat(600, 1960),
      ...flat(60, 160),
      ...flat(200, 760),
      ...flat(60, 160),
    ]);
    const fridge = appliance('f', 'Frigorífico', 104);
    const kettle = appliance('k', 'Chaleira', 1960);
    const heater = appliance('h', 'Termoacumulador', 1850);
    const named = classify(cycles, [fridge, kettle, heater]);
    expect(cycles.map((cycle) => named.get(cycle.start)?.label ?? null)).toEqual([
      'Frigorífico',
      'Chaleira',
      'Frigorífico',
      'Termoacumulador',
      null,
    ]);
  });

  it('keeps the shapes apart: pulses, and appliances with several states', () => {
    const cycles = cyclesOf([
      ...flat(30, 160),
      ...pulses(6, 10, 10, 2000, 160),
      ...flat(600, 160),
      ...flat(150, 2160),
      ...flat(60, 160),
      // A washing machine: heating 2000 W, then the motor at 400 W.
      ...flat(600, 2160),
      ...flat(600, 560),
      ...flat(60, 160),
    ]);
    const hob = appliance('p', 'Placa', 2000, { pulsing: true });
    const kettle = appliance('k', 'Chaleira', 2000);
    const washer = appliance('w', 'Máquina de lavar', 2000, { statesW: [2000, 400] });
    const named = classify(cycles, [hob, kettle, washer]);
    expect(cycles.map((cycle) => named.get(cycle.start)?.label)).toEqual([
      'Placa',
      'Chaleira',
      'Máquina de lavar',
    ]);
    // 1200 s: half to twice.
    expect(describeCycle(cycles[2]!)).toEqual({
      periodS: null,
      powerW: 2000,
      statesW: [2000, 400],
      pulsing: false,
      minDurationS: 600,
      maxDurationS: 2400,
      heats: null,
    });
  });

  it('names a group by most of its cycles, from its descriptor', () => {
    const cycles = cyclesOf([
      ...flat(30, 160),
      ...flat(300, 260),
      ...flat(300, 160),
      ...flat(300, 260),
      ...flat(300, 160),
    ]);
    const [group] = groupCycles(cycles);
    const fridge = { id: 'f', label: 'Frigorífico', ...describeGroup(group!) };
    // Cycles of 300 s: 150 to 600 s.
    expect(fridge).toMatchObject({
      powerW: 100,
      statesW: [100],
      pulsing: false,
      minDurationS: 150,
      maxDurationS: 600,
    });
    expect(groupAppliance(group!, classify(cycles, [fridge]))).toBe(fridge);
    expect(groupAppliance(group!, new Map())).toBeNull();
  });

  it('leaves a group unnamed when fewer than half of its cycles fit', () => {
    const cycles = cyclesOf([
      ...flat(30, 160),
      ...[0, 1, 2, 3].flatMap(() => [...flat(300, 260), ...flat(300, 160)]),
    ]);
    const [group] = groupCycles(cycles);
    expect(group!.cycles).toHaveLength(4);
    const fridge = appliance('f', 'Frigorífico', 100);
    const fitting = (count: number) =>
      new Map(group!.cycles.slice(0, count).map((cycle) => [cycle.start, fridge]));
    expect(groupAppliance(group!, fitting(1))).toBeNull();
    // Half is enough.
    expect(groupAppliance(group!, fitting(2))).toBe(fridge);
  });

  it('gives a tie to the appliance named last (a correction)', () => {
    const cycles = cyclesOf([...flat(30, 160), ...flat(600, 2120), ...flat(60, 160)]);
    const washer = { ...appliance('w', 'Máquina de lavar', 1960), createdAt: 100 };
    const dishwasher = { ...appliance('d', 'Máquina da loiça', 1960), createdAt: 200 };
    expect(classify(cycles, [dishwasher, washer]).get(cycles[0]!.start)).toBe(dishwasher);
    expect(classify(cycles, [washer, dishwasher]).get(cycles[0]!.start)).toBe(dishwasher);
  });

  it('does not take a 150 W television for a 110 W fridge', () => {
    const cycles = cyclesOf([...flat(30, 160), ...flat(600, 310), ...flat(60, 160)]);
    expect(classify(cycles, [appliance('f', 'Frigorífico', 110)]).size).toBe(0);
    expect(classify(cycles, [appliance('t', 'Televisão', 140)]).size).toBe(1);
  });
});

describe('durations', () => {
  it('learns the rhythm of a pulsing appliance when one of its uses is named again', () => {
    const use = cyclesOf([...flat(60, 160), ...pulses(10, 30, 30, 2150, 160), ...flat(90, 160)]);
    const descriptor = describeCycle(use[0]!);
    expect(descriptor.periodS).toBe(60);
    const airfryer = appliance('a', 'Airfryer', 2084, {
      pulsing: true,
      minDurationS: 400,
      maxDurationS: 1700,
    });
    expect(nameAppliance('Airfryer', descriptor, [airfryer])).toMatchObject({
      kind: 'widen',
      periodS: 60,
    });
  });

  // A kettle of 2000 W for 3 min and a washing machine heating at 2000 W for 11 min.
  const day = [
    ...flat(30, 160),
    ...flat(180, 2160),
    ...flat(600, 160),
    ...flat(660, 2160),
    ...flat(60, 160),
  ];

  it('keeps a kettle apart from a washing machine heating at the same power', () => {
    const cycles = cyclesOf(day);
    const washer = { id: 'w', label: 'Máquina de lavar', ...describeCycle(cycles[1]!) };
    expect(washer).toMatchObject({ minDurationS: 330, maxDurationS: 1320 });
    const named = classify(cycles, [washer]);
    expect(cycles.map((cycle) => named.get(cycle.start)?.label ?? null)).toEqual([
      null,
      'Máquina de lavar',
    ]);
    // Named before there were ranges: any duration fits.
    expect(classify(cycles, [appliance('o', 'Antigo', 2000)]).size).toBe(2);
  });

  it('widens the range when the same appliance is named in another programme', () => {
    const washer = appliance('w', 'Máquina de lavar', 1961, {
      minDurationS: 337,
      maxDurationS: 1348,
    });
    // A 60 °C programme heating for 30 min, named the same (case and spaces apart).
    const long = describeCycle(
      cyclesOf([...flat(30, 160), ...flat(1800, 2120), ...flat(60, 160)])[0]!,
    );
    expect(nameAppliance(' máquina de LAVAR ', long, [washer])).toEqual({
      kind: 'widen',
      appliance: washer,
      durations: { minS: 337, maxS: 3600 },
      periodS: null,
    });
    // Another name, or another shape, is another appliance.
    expect(nameAppliance('Chaleira', long, [washer])).toEqual({ kind: 'create' });
    expect(nameAppliance('Máquina de lavar', { ...long, statesW: [1960, 400] }, [washer])).toEqual({
      kind: 'create',
    });
    expect(durationRange([1])).toEqual({ minS: 1, maxS: 2 });
  });

  it('tells when two appliances cannot be kept apart', () => {
    // The washing machine and the dishwasher of 26/10, both heating water.
    const washer = appliance('w', 'Máquina de lavar', 1961, {
      minDurationS: 337,
      maxDurationS: 1348,
    });
    const dishwasher = { ...washer, powerW: 2033, minDurationS: 365, maxDurationS: 1462 };
    expect(confusable(washer, dishwasher)).toBe(true);
    // A kettle: 2 kW too, but 3 minutes.
    expect(confusable(washer, { ...washer, minDurationS: 90, maxDurationS: 300 })).toBe(false);
    expect(confusable(washer, { ...washer, powerW: 1200 })).toBe(false);
  });

  it('adds up descriptors with the same name', () => {
    const cycles = cyclesOf(day);
    const named = classify(cycles, [
      appliance('a', 'Máquina de lavar', 2000, { minDurationS: 100, maxDurationS: 300 }),
      appliance('b', 'Máquina de lavar ', 2000, { minDurationS: 500, maxDurationS: 900 }),
    ]);
    const { totals } = applianceTotals(cycles, named, 1000);
    expect(totals.map((total) => [total.appliance.id, total.cycles])).toEqual([['a', 2]]);
  });
});

describe('applianceTotals', () => {
  it('adds the energy per appliance and the share of the day it explains', () => {
    // Two fridge cycles of 300 s at 100 W (8 Wh each) and a kettle of 120 s at 2000 W (67 Wh).
    const power = [
      ...flat(30, 160),
      ...flat(300, 260),
      ...flat(300, 160),
      ...flat(120, 2160),
      ...flat(60, 160),
      ...flat(300, 260),
      ...flat(60, 160),
    ];
    const cycles = cyclesOf(power);
    const fridge = appliance('f', 'Frigorífico', 100);
    const kettle = appliance('k', 'Chaleira', 2000);
    const day = seriesEnergyWh(series(power));
    // 160 W × 1170 s + 100 W × 600 s + 2000 W × 120 s = 487 200 J = 135 Wh.
    expect(day).toBe(135);
    const { totals, explainedPct } = applianceTotals(
      cycles,
      classify(cycles, [fridge, kettle]),
      day,
    );
    expect(totals.map((total) => [total.appliance.label, total.cycles, total.energyWh])).toEqual([
      ['Chaleira', 1, 67],
      ['Frigorífico', 2, 16],
    ]);
    // (67 + 16) / 135.
    expect(explainedPct).toBe(61);
    expect(applianceTotals(cycles, new Map(), 0).explainedPct).toBeNull();
  });

  it('counts missing seconds as nothing', () => {
    expect(seriesEnergyWh(series([3600, MISSING, 3600]))).toBe(2);
  });
});

describe('naming some of the cycles of a group', () => {
  // 100 W four times for 30 to 45 s, and once for an hour: one group by power.
  const cycles = cyclesOf([
    ...flat(30, 160),
    ...[30, 40, 35, 45].flatMap((seconds, index) => [
      ...flat(seconds, 260),
      ...flat(300 + index * 170, 160),
    ]),
    ...flat(3600, 260),
    ...flat(60, 160),
  ]);
  const [group] = groupCycles(cycles);
  const short = group!.cycles.filter((cycle) => cycle.durationS < 60);
  const long = group!.cycles.filter((cycle) => cycle.durationS >= 60);

  it('keeps the long cycle out of the appliance of the short ones', () => {
    expect(group!.count).toBe(5);
    const lamp = { id: 'l', label: 'Candeeiro', ...describeGroup(buildGroup(short)) };
    // 30 to 45 s: 15 to 90 s.
    expect(lamp).toMatchObject({ minDurationS: 15, maxDurationS: 90 });
    expect(long.some((cycle) => fitsAppliance(cycle, lamp))).toBe(false);
    const named = classify(cycles, [lamp]);
    const parts = splitByAppliance([group!], named);
    expect(parts.map((part) => part.count).sort()).toEqual([1, 4]);
    const shortPart = parts.find((part) => part.count === 4)!;
    expect(groupAppliance(shortPart, named)).toBe(lamp);
    expect(
      groupAppliance(
        parts.find((part) => part.count === 1)!,
        named,
      ),
    ).toBeNull();
  });

  it('says when a cycle left out still fits', () => {
    const lamp = { id: 'l', label: 'Candeeiro', ...describeGroup(buildGroup(short.slice(1))) };
    expect(fitsAppliance(short[0]!, lamp)).toBe(true);
  });

  it('leaves a group whole when its cycles are one appliance, or none', () => {
    expect(splitByAppliance([group!], new Map())).toEqual([group]);
  });
});

describe('separateDurations', () => {
  it('cuts the range halfway to the cycles left out', () => {
    // Real: the coffee machine at 19:31 (22 s) named, 19:19 (25 s), 1 min 45 s and 2 min 27 s not.
    const range = durationRange([22]);
    expect(range).toEqual({ minS: 11, maxS: 44 });
    expect(separateDurations(range, [22], [105, 147, 25])).toEqual({ minS: 11, maxS: 23 });
    // The other way round: 25 s named, 22 s left out.
    expect(separateDurations(durationRange([25]), [25], [22])).toEqual({ minS: 24, maxS: 50 });
  });

  it('keeps every chosen duration, even next to one left out', () => {
    expect(separateDurations({ minS: 10, maxS: 100 }, [30], [31])).toEqual({ minS: 10, maxS: 30 });
    expect(separateDurations({ minS: 10, maxS: 100 }, [30], [29])).toEqual({ minS: 30, maxS: 100 });
  });

  it('cannot cut out a duration among the chosen ones', () => {
    expect(separateDurations({ minS: 10, maxS: 100 }, [20, 40], [30])).toEqual({
      minS: 10,
      maxS: 100,
    });
  });
});

describe('alsoFits', () => {
  // 12/12/2026: a toaster of 1.5 kW for 1 min 36 s, as the microwave is.
  const [toast] = cyclesOf([...flat(30, 100), ...flat(96, 1600), ...flat(30, 100)]);
  const micro = appliance('m', 'Microondas', 1545);
  const toaster = appliance('t', 'Tostadeira', 1510);
  const kettle = appliance('k', 'Chaleira', 1398);

  it('names the other appliances the cycle fits, the closest first, once each', () => {
    const second = appliance('m2', 'microondas', 1629);
    expect(alsoFits(toast!, toaster, [toaster, micro, second, kettle])).toEqual(['Microondas']);
    expect(alsoFits(toast!, micro, [toaster, micro, kettle])).toEqual(['Tostadeira']);
  });

  it('is empty when only its own fits', () => {
    expect(alsoFits(toast!, toaster, [toaster, kettle])).toEqual([]);
  });
});
