// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { PlugLabel } from '../domain/plug-labels';
import type { Appliance } from './appliances';
import type { Cycle } from './cycles';
import type { CycleCheck } from './plug-check';
import { nameByPlugLabels, plugLabelOf, plugLessons } from './plug-lessons';

const T = 1_790_000_000;
/** The plug's use peaking at 1 600 W, at any moment. */
const usePeak = () => 1600;

function cycle(start: number, durationS: number, powerW: number): Cycle {
  const at = T + start;
  return {
    start: at,
    end: at + durationS,
    durationS,
    powerW,
    powerW230: powerW,
    states: [{ from: at, powerW }],
  } as unknown as Cycle;
}

const base = { pulsing: false, heats: null, minDurationS: null, maxDurationS: null };
const micro: Appliance = { ...base, id: 'm', label: 'Microondas', powerW: 1545, statesW: [1545] };
const kitchen = (name = 'Cozinha'): Extract<CycleCheck, { kind: 'confirmed' }> => ({
  kind: 'confirmed',
  meter: 'c:0',
  name,
  plugW: 1600,
  judgedBy: ['c:0'],
});
const toast1 = cycle(0, 284, 1500);
const toast2 = cycle(600, 96, 1510);
const day = {
  cycles: [toast1, toast2],
  byCycle: new Map<number, CycleCheck>([
    [toast1.start, kitchen()],
    [toast2.start, kitchen()],
  ]),
};
const plugged: PlugLabel = {
  id: 'p',
  deviceId: 'c',
  kind: 'plugged',
  start: T - 60,
  end: null,
  label: 'Tostadeira',
  signature: null,
};

describe('plugLabelOf', () => {
  it('is what was said on the plug that saw the cycle start', () => {
    expect(plugLabelOf(toast1, kitchen(), [plugged])?.label).toBe('Tostadeira');
    expect(plugLabelOf(toast1, { kind: 'elsewhere', judgedBy: ['c:0'] }, [plugged])).toBeNull();
    expect(plugLabelOf(toast1, { ...kitchen(), meter: 'q:0' }, [plugged])).toBeNull();
  });
});

describe('nameByPlugLabels', () => {
  it('leaves a cycle unnamed rather than another appliance of a like power, until learnt', () => {
    const names = new Map([[toast1.start, micro]]);
    expect(nameByPlugLabels(day, names, [plugged], [micro]).has(toast1.start)).toBe(false);
  });

  it('names it after the appliance learnt, whatever its duration', () => {
    const toaster: Appliance = {
      ...base,
      id: 't',
      label: 'tostadeira',
      powerW: 1500,
      statesW: [1500],
      minDurationS: 142,
      maxDurationS: 568,
    };
    const names = nameByPlugLabels(
      day,
      new Map([[toast2.start, micro]]),
      [plugged],
      [micro, toaster],
    );
    expect(names.get(toast1.start)?.id).toBe('t');
    expect(names.get(toast2.start)?.id).toBe('t');
  });

  it('names a piece of the appliance after it, the one of the closest power', () => {
    const pizza: Appliance = {
      ...base,
      id: 'z',
      label: 'Pizza Maker',
      powerW: 1194,
      statesW: [1139],
    };
    const lamp = cycle(1200, 2974, 37);
    const said: PlugLabel = { ...plugged, label: 'Pizza Maker', start: T + 1100 };
    const names = nameByPlugLabels(
      { cycles: [lamp], byCycle: new Map([[lamp.start, { ...kitchen(), plugW: 37 }]]) },
      new Map(),
      [said],
      [micro, pizza],
    );
    expect(names.get(lamp.start)?.id).toBe('z');
  });

  it('changes nothing without labels', () => {
    const names = new Map([[toast1.start, micro]]);
    expect(nameByPlugLabels(day, names, [], [micro])).toEqual(names);
  });
});

describe('plugLessons', () => {
  it('learns one cycle per name that no appliance of that name fits', () => {
    const lessons = plugLessons([day], [plugged], [micro], usePeak);
    expect(lessons).toHaveLength(1);
    expect(lessons[0]).toMatchObject({ label: 'Tostadeira', at: toast1.start });
    expect(lessons[0]!.descriptor).toMatchObject({ powerW: 1500, statesW: [1500], pulsing: false });
  });

  it('learns the cycle the appliance does not fit yet: its durations widen', () => {
    const learnt: Appliance = {
      ...base,
      id: 't',
      label: 'Tostadeira',
      powerW: 1500,
      statesW: [1500],
      minDurationS: 142,
      maxDurationS: 568,
    };
    expect(plugLessons([day], [plugged], [learnt], usePeak).map((lesson) => lesson.at)).toEqual([
      toast2.start,
    ]);
    const wide = { ...learnt, minDurationS: 48 };
    expect(plugLessons([day], [plugged], [wide], usePeak)).toEqual([]);
  });

  it('does not learn a piece of the appliance: under half the peak of the plug use', () => {
    // 16/12/2026: a 37 W cycle while the 1 200 W Pizza Maker was on the kitchen plug.
    const lamp = cycle(0, 2974, 37);
    const heat = cycle(300, 600, 1194);
    const pieces = {
      cycles: [lamp, heat],
      byCycle: new Map<number, CycleCheck>([
        [lamp.start, { ...kitchen(), plugW: 37 }],
        [heat.start, { ...kitchen(), plugW: 1200 }],
      ]),
    };
    const said: PlugLabel = { ...plugged, label: 'Pizza Maker' };
    const peakAt = (meter: string) => (meter === 'c:0' ? 1210 : null);
    const lessons = plugLessons([pieces], [said], [], peakAt);
    expect(lessons.map((lesson) => lesson.at)).toEqual([heat.start]);
    expect(lessons[0]!.descriptor.powerW).toBe(1194);
    // Without the plug's use (a blip of a few seconds), nothing.
    expect(plugLessons([pieces], [said], [], () => null)).toEqual([]);
  });

  it('does not learn a cycle under 50 W, even the whole use', () => {
    // 17/12/2026: a 6 s blip of 30 W on the kitchen plug.
    const blip = cycle(0, 6, 30);
    const small = { cycles: [blip], byCycle: new Map([[blip.start, { ...kitchen(), plugW: 30 }]]) };
    const said: PlugLabel = { ...plugged, label: 'Pizza Maker' };
    expect(plugLessons([small], [said], [], () => 30)).toEqual([]);
  });

  it('learns nothing from a cycle no plug with a name saw', () => {
    const unnamed = { ...day, byCycle: new Map<number, CycleCheck>() };
    expect(plugLessons([unnamed], [plugged], [micro], usePeak)).toEqual([]);
    expect(plugLessons([day], [], [micro], usePeak)).toEqual([]);
  });
});
