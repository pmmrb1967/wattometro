// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * What goes over a plug's fast channel (docs/shelly.md, "Ligar e desligar"):
 * the Shelly's JSON-RPC 2.0 frames (its RPC protocol over its outbound
 * WebSocket). Only the relay is read from them; the measurements they carry
 * are dropped (they come with the minute, by /v1/ingest).
 */

export interface Frame {
  kind: 'response' | 'status' | 'other';
  /** A response: the id of the request it answers, and the error if the plug refused. */
  id?: number;
  error?: string;
  /** A NotifyStatus that says the relay changed: on or off, and what changed it. */
  relay?: { on: boolean; source: string | null };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The relay's channel on the plugs (Plug M Gen3: switch:0). */
export const RELAY = 'switch:0';

export function readFrame(text: string): Frame {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { kind: 'other' };
  }
  if (!isObject(data)) return { kind: 'other' };
  if (typeof data.id === 'number' && ('result' in data || 'error' in data)) {
    const error = isObject(data.error) ? String(data.error.message ?? data.error.code) : undefined;
    return { kind: 'response', id: data.id, ...(error !== undefined ? { error } : {}) };
  }
  if (data.method === 'NotifyStatus' && isObject(data.params)) {
    const relay = data.params[RELAY];
    if (isObject(relay) && typeof relay.output === 'boolean') {
      const source = typeof relay.source === 'string' ? relay.source : null;
      return { kind: 'status', relay: { on: relay.output, source } };
    }
    return { kind: 'status' };
  }
  return { kind: 'other' };
}

/** Switch.Set for the relay, as a request the plug answers with the same id. */
export function switchRequest(id: number, on: boolean): string {
  return JSON.stringify({ id, src: 'wattometro', method: 'Switch.Set', params: { id: 0, on } });
}
