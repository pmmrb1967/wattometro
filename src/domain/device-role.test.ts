// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { houseDevices, isHouseDevice, isHouseMeter, meterDeviceId } from './device-role';

const devices = [
  { id: 'em', role: 'house' as const },
  { id: 'plug', role: 'appliance' as const },
  { id: 'oven', role: 'circuit' as const },
];

describe('device roles', () => {
  it('reads the device of a meter', () => {
    expect(meterDeviceId('em:0')).toBe('em');
    expect(meterDeviceId('em:1')).toBe('em');
    expect(meterDeviceId('eredes')).toBeNull();
  });

  it('keeps E-Redes and the house Shelly as the house, never a plug or a circuit', () => {
    expect(isHouseMeter('eredes', devices)).toBe(true);
    expect(isHouseMeter('em:1', devices)).toBe(true);
    expect(isHouseMeter('plug:0', devices)).toBe(false);
    expect(isHouseMeter('oven:0', devices)).toBe(false);
    expect(houseDevices(devices).map((d) => d.id)).toEqual(['em']);
  });

  it('counts a device no longer listed as the house', () => {
    expect(isHouseDevice('gone', devices)).toBe(true);
    expect(isHouseMeter('gone:0', [])).toBe(true);
  });
});
