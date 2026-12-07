// SPDX-License-Identifier: AGPL-3.0-or-later
import { houseDevices, isHouseMeter } from '../domain/device-role';
import { t } from '../i18n/pt-PT';
import type { Device, EnergyMeter } from './api';

/** Not a meter: E-Redes up to its last day, then the main Shelly (household-energy.ts). */
export const HOUSE_METER = 'house';

/**
 * The household's name (Definições) with where the data comes from: "Casa
 * (E-Redes + Shelly)", "Casa (E-Redes)", "Casa (Shelly)". With more than one
 * Shelly measuring the house, a channel other than the first, or a plug or a
 * circuit (src/domain/device-role.ts), the Shelly's name tells them apart.
 */
export function meterLabel(meter: string, devices: Device[], houseName: string): string {
  if (meter === HOUSE_METER) return t.tariffs.houseMeter(houseName);
  if (meter === 'eredes') return t.tariffs.eredesMeter(houseName);
  const whole =
    houseDevices(devices).length <= 1 && meter.endsWith(':0') && isHouseMeter(meter, devices);
  return t.tariffs.shellyMeter(whole ? houseName : shellyName(meter, devices));
}

/** The Shelly's name, with its channel when not the first. */
export function shellyName(meter: string, devices: readonly Pick<Device, 'id' | 'name'>[]): string {
  const [deviceId, channel] = meter.split(':');
  const name = devices.find((device) => device.id === deviceId)?.name ?? deviceId ?? meter;
  return channel && channel !== '0' ? `${name} · ${t.now.channel(Number(channel))}` : name;
}

/**
 * The house's Shelly beside E-Redes ("Consumo"): just "Shelly" when it is the
 * only one, measuring the whole house; otherwise its name tells which.
 */
export function shellySeriesName(
  meter: string | null,
  devices: readonly Pick<Device, 'id' | 'name' | 'role'>[],
): string {
  if (meter === null || (houseDevices(devices).length <= 1 && meter.endsWith(':0'))) {
    return t.consumption.charts.shellySeries;
  }
  return t.tariffs.shellyMeter(shellyName(meter, devices));
}

/** The meter with the most data; E-Redes on a tie (the billing reference). */
export function busiestMeter(meters: readonly EnergyMeter[]): string | null {
  const best = [...meters].sort(
    (a, b) => b.days - a.days || Number(b.meter === 'eredes') - Number(a.meter === 'eredes'),
  )[0];
  return best?.meter ?? null;
}

/**
 * The meters that measure the whole house (E-Redes and the house's Shellies);
 * a plug or a circuit never stands for it (src/domain/device-role.ts).
 */
export function houseMeters<T extends { meter: string }>(
  meters: readonly T[],
  devices: readonly Pick<Device, 'id' | 'role'>[],
): T[] {
  return meters.filter((item) => isHouseMeter(item.meter, devices));
}
