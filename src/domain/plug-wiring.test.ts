// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { LocalDate } from '../lib/time';
import { measureWiring, plugWiring, type WiringDay } from './plug-wiring';

/** A day of the heater's plug: idle 2.2 V above the board, on `onDv` (6.24 A) when drawing. */
const day = (date: string, onDv = -12, onMinutes = 5, deviceId = 'q'): WiringDay => ({
  deviceId,
  day: date as LocalDate,
  idleMinutes: 1000,
  idleDvSum: 22 * 1000,
  onMinutes,
  onDvSum: onDv * onMinutes,
  onMaSum: 6240 * onMinutes,
});

describe('measureWiring', () => {
  it('is the extra drop at the plug over its current (12/12: 3.4 V at 6.24 A)', () => {
    // (2.2 - -1.2) V / 6.24 A = 0.545 Ω; 545 mΩ × 6.24 A = 3 401 mV.
    expect(measureWiring([day('2026-12-12')])).toEqual({
      resistanceMohm: 545,
      currentMa: 6240,
      dropMv: 3401,
      onMinutes: 5,
    });
  });

  it('takes each day against its own idle level', () => {
    const drifted = { ...day('2026-12-13'), idleDvSum: 25 * 1000, onDvSum: -9 * 5 };
    expect(measureWiring([day('2026-12-12'), drifted])?.resistanceMohm).toBe(545);
  });

  it('needs a few minutes of each kind', () => {
    expect(measureWiring([day('2026-12-12', -12, 2)])).toBeNull();
    expect(measureWiring([{ ...day('2026-12-12'), idleMinutes: 10 }])).toBeNull();
    expect(measureWiring([])).toBeNull();
  });
});

describe('plugWiring', () => {
  const usual = Array.from({ length: 20 }, (_, i) =>
    day(`2026-11-${String(i + 1).padStart(2, '0')}`),
  );

  it('is steady while the last week stays as usual', () => {
    const [plug] = plugWiring(
      [...usual, day('2026-12-10'), day('2026-12-12')],
      '2026-12-13' as LocalDate,
    );
    expect(plug).toMatchObject({ deviceId: 'q', rising: false });
    expect(plug!.recent?.resistanceMohm).toBe(545);
    expect(plug!.usual?.resistanceMohm).toBe(545);
    expect(plug!.byDay).toHaveLength(22);
  });

  it('is rising when the last week is 20 % and 0.1 Ω above the usual', () => {
    // -1.2 V → -2.0 V: (2.2 + 2.0) / 6.24 = 0.673 Ω, 128 mΩ (23 %) more.
    const [plug] = plugWiring([...usual, day('2026-12-12', -20)], '2026-12-13' as LocalDate);
    expect(plug!.recent?.resistanceMohm).toBe(673);
    expect(plug!.rising).toBe(true);
    const [small] = plugWiring([...usual, day('2026-12-12', -16)], '2026-12-13' as LocalDate);
    expect(small!.rising).toBe(false);
  });

  it('keeps each plug apart, and says nothing of the usual without older days', () => {
    const plugs = plugWiring(
      [day('2026-12-12'), day('2026-12-12', -20, 5, 'c')],
      '2026-12-13' as LocalDate,
    );
    expect(plugs.map((plug) => [plug.deviceId, plug.recent?.resistanceMohm, plug.usual])).toEqual([
      ['q', 545, null],
      ['c', 673, null],
    ]);
  });
});
