// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What each Shelly measures (devices.role, migration 0035): the whole house at
 * the panel, one circuit, or a plug with an appliance. Only the house's meters
 * make the house's series, contracted power, voltage quality, power alerts and
 * NILM; circuits and plugs are shown on their own (docs/shelly.md).
 */

export const DEVICE_ROLES = ['house', 'circuit', 'appliance'] as const;

export type DeviceRole = (typeof DEVICE_ROLES)[number];

export interface RoledDevice {
  id: string;
  role: DeviceRole;
}

/** The device of a Shelly meter ('device:channel'); null for E-Redes. */
export function meterDeviceId(meter: string): string | null {
  const colon = meter.lastIndexOf(':');
  return colon > 0 ? meter.slice(0, colon) : null;
}

/**
 * Whether a meter measures the whole house: E-Redes, a 'house' Shelly, or a
 * device no longer listed (its data was the house's before roles existed).
 */
export function isHouseMeter(meter: string, devices: readonly RoledDevice[]): boolean {
  const deviceId = meterDeviceId(meter);
  return deviceId === null || isHouseDevice(deviceId, devices);
}

/** Whether a device measures the whole house; one no longer listed did. */
export function isHouseDevice(deviceId: string, devices: readonly RoledDevice[]): boolean {
  return (devices.find((device) => device.id === deviceId)?.role ?? 'house') === 'house';
}

/** The devices that measure the whole house. */
export function houseDevices<T extends RoledDevice>(devices: readonly T[]): T[] {
  return devices.filter((device) => device.role === 'house');
}
