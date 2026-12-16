// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { recogniseUse, signatureDistance, type KnownUse } from './plug-recognise';

// Seen on the kitchen plug, 9 to 16/12/2026 (signatureOfUse).
const airfryer: KnownUse = {
  deviceId: 'c',
  label: 'Airfryer',
  signature: { powerW: 2012, peakW: 2039, periodS: 53 },
};
const philips: KnownUse = {
  deviceId: 'c',
  label: 'Airfryer Philips',
  signature: { powerW: 1392, peakW: 1422, periodS: null },
};
const toaster: KnownUse = {
  deviceId: 'c',
  label: 'Tostadeira',
  signature: { powerW: 1519, peakW: 1584, periodS: null },
};
const mixer: KnownUse = {
  deviceId: 'c',
  label: 'Batedeira',
  signature: { powerW: 142, peakW: 178, periodS: null },
};
const known = [airfryer, philips, toaster, mixer];

describe('recogniseUse', () => {
  it('knows an appliance again by its look on that plug', () => {
    expect(recogniseUse('c', { powerW: 121, peakW: 188, periodS: null }, known)).toEqual({
      label: 'Batedeira',
      alsoFits: [],
    });
    expect(recogniseUse('c', { powerW: 1990, peakW: 2030, periodS: 55 }, known)?.label).toBe(
      'Airfryer',
    );
  });

  it('says what else looks alike', () => {
    expect(recogniseUse('c', { powerW: 1335, peakW: 1373, periodS: null }, known)).toEqual({
      label: 'Airfryer Philips',
      alsoFits: ['Tostadeira'],
    });
  });

  it('does not know an appliance unlike any, nor what another plug saw', () => {
    expect(recogniseUse('c', { powerW: 62, peakW: 124, periodS: null }, known)).toBeNull();
    expect(recogniseUse('q', mixer.signature, known)).toBeNull();
  });

  it('tells pulses of another rhythm apart', () => {
    expect(
      signatureDistance(airfryer.signature, { powerW: 2012, peakW: 2039, periodS: 90 }),
    ).toBeGreaterThan(1);
  });
});
