// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import type { Device } from './api';
import { houseMeters, meterLabel, shellySeriesName } from './meters';

const device = (id: string, name: string, role: Device['role'] = 'house'): Device => ({
  id,
  name,
  role,
  model: null,
  firmware: null,
  scriptVersion: null,
  createdAt: 0,
  lastSeenAt: null,
  canShed: false,
  keepOn: false,
  keepOnNote: null,
  relayOn: null,
  lastPowerW: null,
  hasLink: false,
  applianceLabels: null,
  other: null,
  leftOnAfterMin: null,
  command: null,
});

describe('shellySeriesName', () => {
  const house = device('d1', 'Quadro geral');

  it('is just "Shelly" for the only one, on its first channel', () => {
    expect(shellySeriesName('d1:0', [house])).toBe('Shelly');
    expect(shellySeriesName(null, [])).toBe('Shelly');
  });

  it('names the Shelly when there are more, or on another channel', () => {
    const kitchen = device('d2', 'Cozinha');
    expect(shellySeriesName('d1:0', [house, kitchen])).toBe('Quadro geral (Shelly)');
    expect(shellySeriesName('d1:1', [house])).toBe('Quadro geral · canal 2 (Shelly)');
  });

  it('still says just "Shelly" with plugs beside the house', () => {
    expect(shellySeriesName('d1:0', [house, device('p1', 'Tomada 1', 'appliance')])).toBe('Shelly');
  });
});

describe('plugs and circuits', () => {
  const devices = [
    device('d1', 'Quadro geral'),
    device('p1', 'Tomada 1', 'appliance'),
    device('c1', 'Forno', 'circuit'),
  ];

  it('never stand for the house', () => {
    const meters = [{ meter: 'eredes' }, { meter: 'd1:0' }, { meter: 'p1:0' }, { meter: 'c1:0' }];
    expect(houseMeters(meters, devices).map((item) => item.meter)).toEqual(['eredes', 'd1:0']);
    // A device no longer listed was the house's before roles existed.
    expect(houseMeters([{ meter: 'old:0' }], devices)).toHaveLength(1);
  });

  it('go by their own names; the house by its name', () => {
    expect(meterLabel('d1:0', devices, 'Casa')).toBe('Casa (Shelly)');
    expect(meterLabel('p1:0', devices, 'Casa')).toBe('Tomada 1 (Shelly)');
    expect(meterLabel('c1:0', devices, 'Casa')).toBe('Forno (Shelly)');
  });
});
