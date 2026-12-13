// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Calls to the project's API, same-origin under /v1; every response is
 * validated with zod. The Shelly devices and their tokens.
 */
import { z } from 'zod';
import { DEVICE_ROLES, type DeviceRole } from '../domain/device-role';
import { type Failure, failure, send } from './client';

const Device = z.object({
  id: z.string(),
  name: z.string(),
  // What it measures; a server older than the app knows only the house.
  role: z.enum(DEVICE_ROLES).default('house'),
  model: z.string().nullable(),
  firmware: z.string().nullable(),
  scriptVersion: z.string().nullable(),
  createdAt: z.number().int(),
  lastSeenAt: z.number().int().nullable(),
  // Switching a plug (docs/shelly.md, "Ligar e desligar"); defaults for an older server.
  canShed: z.boolean().default(false),
  keepOn: z.boolean().default(false),
  keepOnNote: z.string().nullable().default(null),
  /** Its relay as the script last said; null: the script does not say (no switch then). */
  relayOn: z.boolean().nullable().default(null),
  lastPowerW: z.number().int().nullable().default(null),
  /** It has a token for the fast channel (docs/shelly.md, "Canal rápido"). */
  hasLink: z.boolean().default(false),
  /** What is plugged into it (src/domain/plug-appliance.ts); null: several, never warned about. */
  applianceLabels: z.array(z.string()).nullable().default(null),
  /** A use of another power the server found, until dismissed. */
  other: z.object({ since: z.number().int(), powerW: z.number().int() }).nullable().default(null),
  /** Tell when it has drawn power this long, min (src/domain/plug-left-on.ts); null: never. */
  leftOnAfterMin: z.number().int().nullable().default(null),
  /** The latest order for its relay; doneAt null while on its way. */
  command: z
    .object({
      on: z.boolean(),
      source: z.enum(['user', 'auto']),
      createdAt: z.number().int(),
      doneAt: z.number().int().nullable(),
    })
    .nullable()
    .default(null),
});

export type Device = z.infer<typeof Device>;

export async function fetchDevices(): Promise<{ ok: true; devices: Device[] } | Failure> {
  const response = await send('GET', '/v1/devices');
  if (response?.ok) {
    return {
      ok: true,
      devices: z.object({ devices: z.array(Device) }).parse(await response.json()).devices,
    };
  }
  return failure(response, []);
}

/** The token comes only in this response: the server keeps just its hash. */
export async function createDevice(
  name: string,
  role: DeviceRole,
): Promise<{ ok: true; device: Device; token: string } | Failure> {
  const response = await send('POST', '/v1/devices', { name, role });
  if (response?.ok) {
    const created = z.object({ device: Device, token: z.string() }).parse(await response.json());
    return { ok: true, ...created };
  }
  return failure(response, [400]);
}

export interface DeviceChange {
  name: string;
  role: DeviceRole;
  canShed?: boolean;
  keepOn?: boolean;
  keepOnNote?: string | null;
  /** Empty or null: several appliances. */
  applianceLabels?: string[] | null;
  leftOnAfterMin?: number | null;
}

/** Renames a device and sets what it measures and how the app may switch it. */
export async function updateDevice(
  id: string,
  change: DeviceChange,
): Promise<{ ok: true } | Failure> {
  const response = await send('PUT', `/v1/devices/${encodeURIComponent(id)}`, change);
  if (response?.ok) return { ok: true };
  return failure(response, [400]);
}

/** Orders a plug's relay; it reaches the plug with its next minute. */
export async function switchDevice(id: string, on: boolean): Promise<{ ok: true } | Failure> {
  const response = await send('POST', `/v1/devices/${encodeURIComponent(id)}/switch`, { on });
  if (response?.ok) return { ok: true };
  return failure(response, [404]);
}

/** A new token for the plug's fast channel, shown once; the old one stops working. */
export async function createLinkToken(id: string): Promise<{ ok: true; token: string } | Failure> {
  const response = await send('POST', `/v1/devices/${encodeURIComponent(id)}/link-token`);
  if (response?.ok) {
    const { token } = z.object({ token: z.string() }).parse(await response.json());
    return { ok: true, token };
  }
  return failure(response, [404]);
}

export async function revokeDevice(id: string): Promise<{ ok: true } | Failure> {
  const response = await send('DELETE', `/v1/devices/${encodeURIComponent(id)}`);
  if (response?.ok) return { ok: true };
  return failure(response, []);
}

/** Forgets the warning of another appliance on the plug, until its next use. */
export async function dismissPlugOther(id: string): Promise<{ ok: true } | Failure> {
  const response = await send('POST', `/v1/devices/${encodeURIComponent(id)}/other/dismiss`);
  if (response?.ok) return { ok: true };
  return failure(response, [404]);
}
