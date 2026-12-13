// SPDX-License-Identifier: AGPL-3.0-or-later
/** The wiring up to each plug, by day (server/src/routes/plug-wiring.ts, src/domain/plug-wiring.ts). */
import { z } from 'zod';
import type { WiringDay } from '../domain/plug-wiring';
import type { LocalDate } from '../lib/time';
import { type Failure, failure, send } from './client';

const Day = z.object({
  deviceId: z.string(),
  day: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .transform((day) => day as LocalDate),
  idleMinutes: z.number().int(),
  idleDvSum: z.number().int(),
  onMinutes: z.number().int(),
  onDvSum: z.number().int(),
  onMaSum: z.number().int(),
}) satisfies z.ZodType<WiringDay, unknown>;

export async function fetchPlugWiring(): Promise<{ ok: true; days: WiringDay[] } | Failure> {
  const response = await send('GET', '/v1/plug-wiring');
  if (response?.ok) {
    const { days } = z.object({ days: z.array(Day) }).parse(await response.json());
    return { ok: true, days };
  }
  return failure(response, []);
}
