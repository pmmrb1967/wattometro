// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What was on each plug, and when (server/src/routes/plug-labels.ts,
 * src/domain/plug-labels.ts).
 */
import { z } from 'zod';
import type { PlugLabel, PlugSignature } from '../domain/plug-labels';
import { type Failure, failure, send } from './client';

const Label = z.object({
  id: z.string(),
  deviceId: z.string(),
  kind: z.enum(['plugged', 'use']),
  start: z.number().int(),
  end: z.number().int().nullable(),
  label: z.string(),
  signature: z
    .object({
      powerW: z.number().int(),
      peakW: z.number().int(),
      periodS: z.number().int().nullable(),
    })
    .nullable(),
}) satisfies z.ZodType<PlugLabel>;

/** The labels overlapping [from, to) (at most 31 days). */
export async function fetchPlugLabels(
  from: number,
  to: number,
): Promise<{ ok: true; labels: PlugLabel[] } | Failure> {
  const response = await send('GET', `/v1/plug-labels?from=${from}&to=${to}`);
  if (response?.ok) {
    const { labels } = z.object({ labels: z.array(Label) }).parse(await response.json());
    return { ok: true, labels };
  }
  return failure(response, [400]);
}

/** The latest uses named with how they looked (src/nilm/plug-recognise.ts). */
export async function fetchKnownUses(): Promise<{ ok: true; labels: PlugLabel[] } | Failure> {
  const response = await send('GET', '/v1/plug-uses/known');
  if (response?.ok) {
    const { labels } = z.object({ labels: z.array(Label) }).parse(await response.json());
    return { ok: true, labels };
  }
  return failure(response, []);
}

/** What is plugged in from now on; null: nothing said (a plug for several). */
export async function setPlugged(
  deviceId: string,
  label: string | null,
): Promise<{ ok: true } | Failure> {
  const response = await send('PUT', `/v1/devices/${encodeURIComponent(deviceId)}/plugged`, {
    label,
  });
  if (response?.ok) return { ok: true };
  return failure(response, [400, 404]);
}

/** Names one use of a plug afterwards ("o que era?"), with how it looked on the plug. */
export async function nameUse(
  deviceId: string,
  use: { start: number; end: number; label: string; signature?: PlugSignature },
): Promise<{ ok: true; label: PlugLabel } | Failure> {
  const response = await send('POST', `/v1/devices/${encodeURIComponent(deviceId)}/uses`, use);
  if (response?.ok) {
    return { ok: true, label: z.object({ label: Label }).parse(await response.json()).label };
  }
  return failure(response, [400, 404]);
}

export async function deletePlugLabel(id: string): Promise<{ ok: true } | Failure> {
  const response = await send('DELETE', `/v1/plug-labels/${encodeURIComponent(id)}`);
  if (response?.ok) return { ok: true };
  return failure(response, [404]);
}
