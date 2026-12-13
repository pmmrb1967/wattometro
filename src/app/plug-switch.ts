// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The plugs' relays for "Tomadas e circuitos" (docs/shelly.md, "Ligar e
 * desligar"): GET /v1/devices, again every POLL_PENDING_MS while an order is
 * on its way (it reaches the plug with its next minute) and every POLL_MS
 * otherwise; and the user's orders (POST /v1/devices/:id/switch).
 */
import { useCallback, useEffect, useState } from 'react';
import { PLUG_ON_W } from '../nilm/plug-check';
import { dismissPlugOther, fetchDevices, switchDevice, type Device, type Failure } from './api';

export const POLL_MS = 60_000;
export const POLL_PENDING_MS = 15_000;

/**
 * Switching off a plug marked "not to interrupt" asks first, but only while
 * something on it draws power (its last minute at PLUG_ON_W or more): an
 * empty plug is just switched.
 */
export const askBeforeOff = (device: Pick<Device, 'keepOn' | 'lastPowerW'>) =>
  device.keepOn && (device.lastPowerW ?? 0) >= PLUG_ON_W;

/** An order sent and not yet applied by the plug. */
export const pendingOrder = (device: Device) =>
  device.command !== null && device.command.doneAt === null ? device.command : null;

export function usePlugSwitches(): {
  /** By device id; empty until read. */
  devices: ReadonlyMap<string, Device>;
  order: (id: string, on: boolean) => Promise<{ ok: true } | Failure>;
  /** Forgets the warning of another appliance on a plug (src/domain/plug-appliance.ts). */
  dismiss: (id: string) => Promise<{ ok: true } | Failure>;
} {
  const [devices, setDevices] = useState<ReadonlyMap<string, Device>>(new Map());
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () =>
      void fetchDevices().then((outcome) => {
        if (!active) return;
        const list = outcome.ok ? outcome.devices : null;
        if (list) setDevices(new Map(list.map((device) => [device.id, device])));
        const waiting = list?.some((device) => pendingOrder(device) !== null) ?? false;
        timer = setTimeout(load, waiting ? POLL_PENDING_MS : POLL_MS);
      });
    load();
    return () => {
      active = false;
      if (timer !== null) clearTimeout(timer);
    };
  }, [version]);

  const order = useCallback(async (id: string, on: boolean) => {
    const outcome = await switchDevice(id, on);
    // Read again at once: the order shows as on its way.
    if (outcome.ok) setVersion((value) => value + 1);
    return outcome;
  }, []);

  const dismiss = useCallback(async (id: string) => {
    const outcome = await dismissPlugOther(id);
    if (outcome.ok) setVersion((value) => value + 1);
    return outcome;
  }, []);

  return { devices, order, dismiss };
}
