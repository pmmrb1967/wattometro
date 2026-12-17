// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { Appliance } from './appliances';
import type { Cycle } from './cycles';
import {
  checkCycle,
  checkDay,
  plugLevel,
  plugRiseW,
  plugUses,
  signatureOfUse,
  risesBy,
  tallyByLabel,
  mostlyOnPlug,
  plugOwners,
  renameByPlugs,
  withPlugged,
  assignedPlugs,
  saidPlugs,
  plugUsePeaks,
  quartersOfUse,
  tallyCycles,
  type CycleCheck,
  type PlugTrace,
} from './plug-check';
import { MISSING } from './series';

const START = 1_790_000_040 - (1_790_000_040 % 60); // a whole minute

/** A per-second trace: `segments` of [seconds, watts]. */
function seconds(segments: [number, number][], name = 'Cozinha'): PlugTrace {
  const power = segments.flatMap(([length, watts]) => Array<number>(length).fill(watts));
  return { meter: `${name}:0`, name, start: START, stepS: 1, power: Int32Array.from(power) };
}

/** A minute trace: one value per minute. */
function minutes(values: number[], name = 'Quarto PB'): PlugTrace {
  return { meter: `${name}:0`, name, start: START, stepS: 60, power: Int32Array.from(values) };
}

/** A one-state cycle of `powerW` from `start` (seconds after START) for `durationS`. */
function cycle(start: number, durationS: number, powerW: number): Cycle {
  const at = START + start;
  const step = { ts: at, deltaW: powerW, deltaW230: powerW, deltaVar: 0 };
  return {
    on: step,
    off: { ...step, ts: at + durationS, deltaW: -powerW, deltaW230: -powerW },
    start: at,
    end: at + durationS,
    durationS,
    powerW,
    powerW230: powerW,
    nonActiveVar: 0,
    energyWh: Math.round((powerW * durationS) / 3600),
    states: [{ from: at, powerW }],
  } as unknown as Cycle;
}

describe('plugLevel', () => {
  it('takes the median of the slots wholly inside, skipping missing ones', () => {
    const trace = seconds([
      [3, 10],
      [1, MISSING],
      [3, 50],
    ]);
    // Slots 0..6: 10 10 10 – 50 50 50 → median of six values (10, 50) = 30.
    expect(plugLevel(trace, START, START + 7)).toBe(30);
    expect(plugLevel(trace, START + 4, START + 7)).toBe(50);
    expect(plugLevel(trace, START + 3, START + 4)).toBeNull();
  });

  it('counts a minute only when the range covers it whole', () => {
    const trace = minutes([100, 200, 300]);
    expect(plugLevel(trace, START + 30, START + 150)).toBe(200);
    expect(plugLevel(trace, START + 30, START + 90)).toBeNull();
  });
});

describe('plugRiseW', () => {
  it('compares the seconds before the start with those after its surge', () => {
    // 2 W idle for 20 s, then a 1 800 W toaster with a 2 s surge of 2 500 W.
    const trace = seconds([
      [20, 2],
      [2, 2500],
      [120, 1800],
    ]);
    expect(plugRiseW(trace, cycle(20, 120, 1790))).toBe(1798);
  });

  it('cannot tell a cycle too short to have values after its surge', () => {
    const trace = seconds([
      [20, 2],
      [4, 1800],
      [20, 2],
    ]);
    expect(plugRiseW(trace, cycle(20, 4, 1800))).toBeNull();
  });

  it('with minutes, compares the whole minute before with the whole minute after', () => {
    // Heater off, then on from 02:30 into minute 2: minutes 1 (off) and 3 (on).
    const trace = minutes([0, 0, 900, 1500, 1500, 0]);
    expect(plugRiseW(trace, cycle(150, 200, 1480))).toBe(1500);
    // Started at 02:30 and over at 03:50: minute 3 is not whole inside it.
    expect(plugRiseW(trace, cycle(150, 80, 1480))).toBeNull();
  });
});

describe('risesBy', () => {
  it('allows the larger of the step tolerance and 15 %', () => {
    // 1 500 W: 10 % = 150, 15 % = 225.
    expect(risesBy(1725, 1500)).toBe(true);
    expect(risesBy(1726, 1500)).toBe(false);
    // 100 W: 30 W of the detector beats 15 W.
    expect(risesBy(130, 100)).toBe(true);
    expect(risesBy(131, 100)).toBe(false);
  });

  it('needs at least half of a small cycle: a plug that hardly moved is not it', () => {
    // 17/12/2026: the kitchen plug rising 3 W "confirmed" a 33 W cycle.
    expect(risesBy(3, 33)).toBe(false);
    expect(risesBy(16, 33)).toBe(false);
    expect(risesBy(17, 33)).toBe(true);
  });
});

describe('checkCycle', () => {
  const kitchen = seconds([
    [60, 1],
    [300, 1200],
    [300, 1],
  ]);
  const heater = minutes(Array<number>(11).fill(0), 'Quarto PB');

  it('names the plug whose power rose by the cycle', () => {
    expect(checkCycle(cycle(60, 300, 1150), [heater, kitchen])).toEqual({
      kind: 'confirmed',
      meter: 'Cozinha:0',
      name: 'Cozinha',
      plugW: 1199,
      judgedBy: ['Quarto PB:0', 'Cozinha:0'],
    });
  });

  it('says elsewhere when the plugs were quiet', () => {
    expect(checkCycle(cycle(400, 200, 2000), [heater, kitchen])).toEqual({
      kind: 'elsewhere',
      judgedBy: ['Quarto PB:0', 'Cozinha:0'],
    });
  });

  it('lets only the plugs that could tell judge a short cycle', () => {
    // 20 s: the kitchen's seconds tell, the heater's minutes cannot.
    expect(checkCycle(cycle(400, 20, 2000), [heater, kitchen])).toEqual({
      kind: 'elsewhere',
      judgedBy: ['Cozinha:0'],
    });
  });

  it('says unknown when no plug could judge', () => {
    expect(checkCycle(cycle(60, 300, 1150), [])).toEqual({ kind: 'unknown', judgedBy: [] });
  });
});

describe('plugUses', () => {
  it('keeps a pause of a minute inside the use and drops short bursts', () => {
    const trace = seconds([
      [10, 0],
      [100, 1500],
      [60, 0], // a pause of a minute: still the same use
      [100, 1500],
      [400, 0],
      [20, 600], // 20 s: too short to report
      [10, 0],
    ]);
    expect(plugUses(trace)).toEqual([
      { meter: 'Cozinha:0', name: 'Cozinha', start: START + 10, end: START + 270, powerW: 1500 },
    ]);
  });

  it('ends a use after more than a minute stopped', () => {
    const trace = seconds([
      [100, 1500],
      [61, 0],
      [100, 1500],
    ]);
    expect(plugUses(trace).map((use) => [use.start - START, use.end - START])).toEqual([
      [0, 100],
      [161, 261],
    ]);
  });

  it('ends a use where another appliance took its place', () => {
    const trace = seconds([
      [120, 1500],
      [20, 0], // unplugged, the mixer plugged in
      [120, 140],
    ]);
    expect(plugUses(trace).map((use) => [use.start - START, use.powerW])).toEqual([
      [0, 1500],
      [140, 140],
    ]);
  });

  it("keeps an airfryer's pulses together: its fan runs between them", () => {
    const pulses: [number, number][] = [];
    for (let pulse = 0; pulse < 6; pulse++) pulses.push([22, 2000], [30, 18]);
    expect(plugUses(seconds(pulses))).toHaveLength(1);
    // A mixer's pauses draw nothing, but its power comes back the same.
    const mixer: [number, number][] = [];
    for (let burst = 0; burst < 6; burst++) mixer.push([15, 130], [20, 0]);
    expect(plugUses(seconds(mixer))).toHaveLength(1);
  });
});

describe('signatureOfUse', () => {
  it("keeps the power, the high end and a thermostat's rhythm", () => {
    const pulses: [number, number][] = [];
    for (let pulse = 0; pulse < 6; pulse++) pulses.push([22, 2000], [30, 18]);
    const trace = seconds(pulses);
    const [use] = plugUses(trace);
    expect(signatureOfUse(trace, use!)).toEqual({ powerW: 2000, peakW: 2000, periodS: 52 });
  });

  it('has no rhythm for a steady use, nor with minutes only', () => {
    const trace = seconds([[300, 1500]]);
    expect(signatureOfUse(trace, { start: START, end: START + 300 })).toEqual({
      powerW: 1500,
      peakW: 1500,
      periodS: null,
    });
  });
});

describe('checkDay', () => {
  it('lists the uses no confirmed cycle started in', () => {
    const trace = seconds([
      [60, 0],
      [300, 1200], // seen by the house
      [300, 0],
      [200, 800], // not seen
      [100, 0],
    ]);
    const seen = cycle(60, 300, 1180);
    const elsewhere = cycle(700, 100, 3000);
    const day = checkDay([seen, elsewhere], [trace]);
    expect(day.byCycle.get(seen.start)?.kind).toBe('confirmed');
    expect(day.byCycle.get(elsewhere.start)?.kind).toBe('elsewhere');
    expect(day.missed.map((use) => [use.start - START, use.end - START, use.powerW])).toEqual([
      [660, 860, 800],
    ]);
  });
});

describe('mostlyOnPlug', () => {
  it('is the appliance on the plug only when the plug saw most of what it could judge', () => {
    expect(mostlyOnPlug({ confirmed: 8, judged: 9 })).toBe(true);
    expect(mostlyOnPlug({ confirmed: 1, judged: 1 })).toBe(true);
    // A 1440 W heater on the plug, three times under a 1400 W kettle's name.
    expect(mostlyOnPlug({ confirmed: 3, judged: 6 })).toBe(false);
    expect(mostlyOnPlug({ confirmed: 1, judged: 4 })).toBe(false);
  });
});

describe('tallyCycles', () => {
  it('counts the confirmed among those that plug judged, with the means', () => {
    const cycles = [
      cycle(0, 100, 1450),
      cycle(1000, 100, 1500),
      cycle(2000, 100, 1520),
      cycle(3000, 30, 1480),
    ];
    const both = ['q:0', 'k:0'];
    const byCycle = new Map<number, CycleCheck>([
      [
        cycles[0]!.start,
        { kind: 'confirmed', meter: 'q:0', name: 'Quarto PB', plugW: 1500, judgedBy: both },
      ],
      [
        cycles[1]!.start,
        { kind: 'confirmed', meter: 'q:0', name: 'Quarto PB', plugW: 1510, judgedBy: both },
      ],
      [cycles[2]!.start, { kind: 'elsewhere', judgedBy: both }],
      // Too short for the heater's minutes: the kitchen alone judged it.
      [cycles[3]!.start, { kind: 'elsewhere', judgedBy: ['k:0'] }],
    ]);
    expect(tallyCycles(cycles, byCycle)).toEqual({
      meter: 'q:0',
      name: 'Quarto PB',
      confirmed: 2,
      judged: 3,
      plugW: 1505,
      appW: 1475,
    });
  });

  it('is null when no plug confirmed any', () => {
    const cycles = [cycle(0, 100, 1450)];
    const byCycle = new Map<number, CycleCheck>([
      [cycles[0]!.start, { kind: 'elsewhere', judgedBy: ['q:0'] }],
    ]);
    expect(tallyCycles(cycles, byCycle)).toBeNull();
  });
});

describe('tallyByLabel', () => {
  it('adds an appliance up over the days, by its name', () => {
    const monday = [cycle(0, 300, 1450), cycle(1000, 300, 1200)];
    const tuesday = [cycle(86_400, 300, 1460)];
    const heater = { label: 'Aquecedor ' };
    const toaster = { label: 'Torradeira' };
    const tallies = tallyByLabel([
      {
        cycles: monday,
        names: new Map([
          [monday[0]!.start, heater],
          [monday[1]!.start, toaster],
        ]),
        byCycle: new Map<number, CycleCheck>([
          [monday[0]!.start, checkCycle(monday[0]!, [])],
          [
            monday[1]!.start,
            { kind: 'confirmed', meter: 'k:0', name: 'Cozinha', plugW: 1180, judgedBy: ['k:0'] },
          ],
        ]),
      },
      {
        cycles: tuesday,
        names: new Map([[tuesday[0]!.start, { label: 'aquecedor' }]]),
        byCycle: new Map<number, CycleCheck>([
          [
            tuesday[0]!.start,
            { kind: 'confirmed', meter: 'q:0', name: 'Quarto PB', plugW: 1500, judgedBy: ['q:0'] },
          ],
        ]),
      },
    ]);
    // Monday's heater cycle no plug could judge: 1 of 1.
    expect(tallies.get('aquecedor')).toMatchObject({ confirmed: 1, judged: 1, plugW: 1500 });
    expect(tallies.get('torradeira')).toMatchObject({ name: 'Cozinha', confirmed: 1, appW: 1200 });
  });
});

describe('the plugs as the truth for the names', () => {
  const heater: Appliance = {
    id: 'h',
    label: 'Aquecedor 2R',
    powerW: 1440,
    statesW: [1440],
    pulsing: false,
    minDurationS: 600,
    maxDurationS: 1400,
    heats: null,
  };
  const kettle: Appliance = {
    ...heater,
    id: 'k',
    label: 'Chaleira',
    powerW: 1400,
    statesW: [1400],
    minDurationS: 56,
    maxDurationS: 226,
  };
  const fan: Appliance = { ...heater, id: 'f', label: 'Ventoinha', powerW: 60, statesW: [60] };
  const plug = 'q:0';
  const seen = (): CycleCheck => ({
    kind: 'confirmed',
    meter: plug,
    name: 'QuartoPB - Aquecedor',
    plugW: 1425,
    judgedBy: [plug],
  });
  const quiet: CycleCheck = { kind: 'elsewhere', judgedBy: [plug] };

  // Four heater cycles the plug saw; four kettle cycles, two of them the heater's (2 of 4).
  const cycles = [
    cycle(0, 900, 1440),
    cycle(2000, 900, 1445),
    cycle(4000, 900, 1435),
    cycle(6000, 900, 1440),
    cycle(8000, 200, 1420),
    cycle(9000, 180, 1430),
    cycle(10_000, 120, 1395),
    cycle(11_000, 90, 1400),
  ];
  const names = new Map<number, Appliance>(
    cycles.map((item, index) => [item.start, index < 4 ? heater : kettle]),
  );
  const byCycle = new Map<number, CycleCheck>(
    cycles.map((item, index) => [item.start, index < 6 ? seen() : quiet]),
  );
  const day = { cycles, names, byCycle };

  it('gives a plug the appliances it saw most of the times, not the one it saw some of', () => {
    expect(plugOwners([day])).toEqual(new Map([[plug, new Set(['aquecedor 2r'])]]));
  });

  it('renames the cycles the plug saw after its own appliance, even shorter than any seen', () => {
    const renamed = renameByPlugs(day, plugOwners([day]), [heater, kettle, fan]);
    expect(cycles.map((item) => renamed.get(item.start)?.label)).toEqual([
      'Aquecedor 2R',
      'Aquecedor 2R',
      'Aquecedor 2R',
      'Aquecedor 2R',
      'Aquecedor 2R',
      'Aquecedor 2R',
      // The plug was quiet: the kettle's indeed.
      'Chaleira',
      'Chaleira',
    ]);
  });

  it("keeps a name when the cycle fits none of the plug's appliances", () => {
    const odd = cycle(12_000, 100, 700);
    const oddDay = {
      cycles: [...cycles, odd],
      names: new Map(names).set(odd.start, fan),
      byCycle: new Map(byCycle).set(odd.start, seen()),
    };
    const renamed = renameByPlugs(oddDay, plugOwners([day]), [heater, kettle, fan]);
    expect(renamed.get(odd.start)?.label).toBe('Ventoinha');
  });

  it('names a cycle the app left unnamed when the plug saw it', () => {
    const unnamed = cycle(14_000, 300, 1450);
    const more = {
      cycles: [...cycles, unnamed],
      names,
      byCycle: new Map(byCycle).set(unnamed.start, seen()),
    };
    expect(renameByPlugs(more, plugOwners([day]), [heater, kettle]).get(unnamed.start)?.label).toBe(
      'Aquecedor 2R',
    );
  });

  it("names a pulsing cycle after a steady appliance of the plug's: a thermostat's on and off", () => {
    const pulsing = { ...cycle(16_000, 1400, 1440), pulses: { periodS: 90 } } as unknown as Cycle;
    const more = {
      cycles: [...cycles, pulsing],
      names,
      byCycle: new Map(byCycle).set(pulsing.start, seen()),
    };
    expect(renameByPlugs(more, plugOwners([day]), [heater, kettle]).get(pulsing.start)?.label).toBe(
      'Aquecedor 2R',
    );
  });
});

describe('withPlugged', () => {
  it('puts what the user said over what was seen, and leaves a plug for several as seen', () => {
    const seen = new Map([
      ['q:0', new Set(['chaleira'])],
      ['k:0', new Set(['airfryer'])],
    ]);
    const owners = withPlugged(seen, [
      { id: 'q', applianceLabels: ['Aquecedor 1R', 'Aquecedor 2R'] },
      { id: 'k', applianceLabels: null },
    ]);
    expect(owners).toEqual(
      new Map([
        ['q:0', new Set(['aquecedor 1r', 'aquecedor 2r'])],
        ['k:0', new Set(['airfryer'])],
      ]),
    );
  });
});

describe('a name the user gave a plug belongs to that plug', () => {
  // 12/12/2026: the toaster on the kitchen plug (1,60 kW), unknown to the app,
  // came out as "Aquecedor 2R", whose plug (QuartoPB) the user had named.
  const base = { pulsing: false, minDurationS: null, maxDurationS: null, heats: null };
  const heater: Appliance = {
    ...base,
    id: 'h',
    label: 'Aquecedor 2R',
    powerW: 1440,
    statesW: [1440],
  };
  const micro: Appliance = { ...base, id: 'm', label: 'Microondas', powerW: 1545, statesW: [1545] };
  const toaster: Appliance = {
    ...base,
    id: 't',
    label: 'Tostadeira',
    powerW: 1510,
    statesW: [1510],
  };
  const devices = [
    { id: 'q', applianceLabels: ['Aquecedor 1R', 'Aquecedor 2R'] },
    { id: 'c', applianceLabels: null },
  ];
  const assigned = assignedPlugs(devices);
  const toast = cycle(0, 284, 1500);
  const dayWith = (check: CycleCheck, named: Appliance = heater) => ({
    cycles: [toast],
    names: new Map([[toast.start, named]]),
    byCycle: new Map([[toast.start, check]]),
  });
  const byKitchen: CycleCheck = {
    kind: 'confirmed',
    meter: 'c:0',
    name: 'Cozinha',
    plugW: 1600,
    judgedBy: ['c:0', 'q:0'],
  };

  it('maps each name the user gave to its plug', () => {
    expect(assignedPlugs(devices)).toEqual(
      new Map([
        ['aquecedor 1r', 'q:0'],
        ['aquecedor 2r', 'q:0'],
      ]),
    );
  });

  it('takes a name away from another plug that seemed to have it', () => {
    const seen = new Map([['c:0', new Set(['aquecedor 2r'])]]);
    expect(withPlugged(seen, devices)).toEqual(
      new Map([['q:0', new Set(['aquecedor 1r', 'aquecedor 2r'])]]),
    );
  });

  it("leaves unnamed a cycle another plug saw, when none of that plug's appliances fits", () => {
    const day = dayWith(byKitchen);
    const owners = withPlugged(plugOwners([day]), devices);
    expect(renameByPlugs(day, owners, [heater, micro], assigned).has(toast.start)).toBe(false);
  });

  it("names it after the other plug's appliance when one fits", () => {
    const owners = withPlugged(new Map([['c:0', new Set(['tostadeira'])]]), devices);
    const renamed = renameByPlugs(dayWith(byKitchen), owners, [heater, micro, toaster], assigned);
    expect(renamed.get(toast.start)?.label).toBe('Tostadeira');
  });

  it("gives it another name when the appliance's own plug was quiet", () => {
    const quiet: CycleCheck = { kind: 'elsewhere', judgedBy: ['q:0'] };
    const owners = withPlugged(new Map(), devices);
    expect(
      renameByPlugs(dayWith(quiet), owners, [heater, micro], assigned).get(toast.start)?.label,
    ).toBe('Microondas');
    expect(renameByPlugs(dayWith(quiet), owners, [heater], assigned).has(toast.start)).toBe(false);
  });

  it("keeps the name when the appliance's plug could not tell, or saw it", () => {
    const unknown: CycleCheck = { kind: 'unknown', judgedBy: [] };
    const owners = withPlugged(new Map(), devices);
    expect(
      renameByPlugs(dayWith(unknown), owners, [heater, micro], assigned).get(toast.start)?.label,
    ).toBe('Aquecedor 2R');
    const seen: CycleCheck = { ...byKitchen, meter: 'q:0', name: 'QuartoPB' };
    expect(
      renameByPlugs(dayWith(seen), owners, [heater, micro], assigned).get(toast.start)?.label,
    ).toBe('Aquecedor 2R');
  });

  it('leaves a name no plug was given as before', () => {
    const owners = withPlugged(new Map(), devices);
    expect(
      renameByPlugs(dayWith(byKitchen, micro), owners, [heater, micro], assigned).get(toast.start)
        ?.label,
    ).toBe('Microondas');
  });
});

describe('a name said on one plug only belongs to that plug', () => {
  // 16/12/2026: the kitchen plug saw 1 of the 13 night cycles called "Pizza Maker".
  const base = { pulsing: false, minDurationS: null, maxDurationS: null, heats: null };
  const small: Appliance = { ...base, id: 'z', label: 'Pizza Maker', powerW: 37, statesW: [35] };
  const night = cycle(0, 3000, 35);
  const said = (deviceId: string) => ({ deviceId, label: 'Pizza Maker' });

  it('maps a name said on one plug, not one said on two', () => {
    expect(saidPlugs([said('c'), said('c')])).toEqual(new Map([['pizza maker', 'c:0']]));
    expect(saidPlugs([said('c'), said('q')])).toEqual(new Map());
  });

  it('what was given in Definições wins', () => {
    const devices = [{ id: 'q', applianceLabels: ['Pizza Maker'] }];
    expect(assignedPlugs(devices, [said('c')])).toEqual(new Map([['pizza maker', 'q:0']]));
  });

  it('takes the name away from a cycle that plug judged and was quiet on', () => {
    const day = {
      cycles: [night],
      names: new Map([[night.start, small]]),
      byCycle: new Map<number, CycleCheck>([
        [night.start, { kind: 'elsewhere', judgedBy: ['c:0'] }],
      ]),
    };
    const assigned = assignedPlugs([], [said('c')]);
    expect(renameByPlugs(day, new Map(), [small], assigned).has(night.start)).toBe(false);
    expect(renameByPlugs(day, new Map(), [small], new Map()).get(night.start)?.id).toBe('z');
  });
});

describe('plugUsePeaks', () => {
  it("is the peak of the plug's use at a moment, null outside one", () => {
    // 2 min off, 10 min at 37 W with the heating at 1 200 W in the middle, then off.
    const trace = seconds([
      [120, 0],
      [200, 37],
      [200, 1200],
      [200, 37],
      [300, 0],
    ]);
    const peakAt = plugUsePeaks([trace]);
    expect(peakAt('Cozinha:0', START + 130)).toBe(1200);
    expect(peakAt('Cozinha:0', START + 60)).toBe(1200); // a little before: the house's step
    expect(peakAt('Cozinha:0', START + 900)).toBeNull();
    expect(peakAt('Outra:0', START + 130)).toBeNull();
  });
});

describe('quartersOfUse', () => {
  it("adds a use's energy up by quarter hour, from the plug's trace", () => {
    // START is a whole minute; the quarter boundary falls after 15 - (START % 900) / 60 minutes.
    const quarter = START - (START % 900);
    const beforeNext = (quarter + 900 - START) / 60;
    const trace = minutes(Array<number>(beforeNext + 2).fill(1200));
    const use = { start: START, end: START + (beforeNext + 2) * 60 };
    expect(quartersOfUse(trace, use)).toEqual([
      { ts: quarter, energyWh: 20 * beforeNext },
      { ts: quarter + 900, energyWh: 40 },
    ]);
  });

  it('skips what is missing', () => {
    const trace = seconds([[60, 3600]]);
    const withGap = {
      ...trace,
      power: Int32Array.from([...trace.power].map((w, i) => (i < 30 ? MISSING : w))),
    };
    expect(quartersOfUse(withGap, { start: START, end: START + 60 })[0]!.energyWh).toBe(30);
  });
});
