// SPDX-License-Identifier: AGPL-3.0-or-later
/** Downloads from ERSE, trying again when the site does not answer in time. */
const WAITS_MS = [10_000, 30_000, 60_000];
const TIMEOUT_MS = 60_000;

export async function fetchErse(
  url: string,
  waits: readonly number[] = WAITS_MS,
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    const wait = waits[attempt];
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'wattometro-erse-sync' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) return response;
      // Only the server's own trouble is worth another try.
      if (response.status < 500 || wait === undefined) {
        throw new Error(`${url}: HTTP ${response.status}`, { cause: 'final' });
      }
    } catch (error) {
      if (wait === undefined || (error instanceof Error && error.cause === 'final')) throw error;
    }
    console.warn(`${url}: no answer, trying again in ${wait / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}
