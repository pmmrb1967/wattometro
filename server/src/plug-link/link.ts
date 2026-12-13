// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The plugs' fast channel (docs/shelly.md, "Ligar e desligar"), behind an
 * interface: on Cloudflare a Durable Object per household holds the plugs'
 * WebSockets (durable.ts); elsewhere it would be a plain WebSocket server.
 * Without one (tests, `wrangler dev` without the binding) every order goes
 * with the plug's next minute, as before.
 */

/** done: the plug switched; offline: no channel now; refused/timeout: it did not answer yes. */
export type LinkResult = 'done' | 'offline' | 'refused' | 'timeout';

export interface PlugLink {
  /** Takes the plug's WebSocket upgrade (the token already checked). */
  connect(householdId: string, deviceId: string, request: Request): Promise<Response>;
  /** Sends Switch.Set to the plug, if connected, and waits briefly for its answer. */
  switch(householdId: string, deviceId: string, on: boolean): Promise<LinkResult>;
}

/** How long an order waits for the plug's answer before it is left to the minute. */
export const LINK_TIMEOUT_MS = 3000;
