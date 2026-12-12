// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Pure helpers of the outbound-WebSocket probe (docs/shelly.md, «Teste do
 * WebSocket de saída»): where the token came from, what a frame is, and which
 * status keys changed. Values are never kept, only names and counts.
 */

export type TokenVia = 'query' | 'path';

/** The token of /ws?token=… or /ws/<token>, and which form carried it. */
export function tokenFrom(url: URL): { token: string; via: TokenVia } | null {
  const query = url.searchParams.get('token');
  if (url.pathname === '/ws' && query) return { token: query, via: 'query' };
  const match = /^\/ws\/([^/]+)$/.exec(url.pathname);
  if (match) return { token: decodeURIComponent(match[1]!), via: 'path' };
  return null;
}

/** Equality that takes the same time wherever the strings differ. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type FrameKind = 'NotifyStatus' | 'NotifyFullStatus' | 'NotifyEvent' | 'response' | 'other';

export interface Frame {
  kind: FrameKind;
  /** The device's id (`src`), e.g. shellyplugmg3-…, when the frame has one. */
  src?: string;
  /** For a response: the id of the request it answers. */
  id?: number | string;
  /** For a response: the error, if the device refused. */
  error?: string;
  /** For NotifyStatus: the changed fields, as component.field (no values). */
  keys: string[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** What a text frame from the Shelly is (JSON-RPC 2.0 as in its RPC protocol). */
export function classify(text: string): Frame {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { kind: 'other', keys: [] };
  }
  if (!isObject(data)) return { kind: 'other', keys: [] };
  const src = typeof data.src === 'string' ? data.src : undefined;
  const method = data.method;
  if (method === 'NotifyStatus' || method === 'NotifyFullStatus' || method === 'NotifyEvent') {
    const keys = method === 'NotifyStatus' && isObject(data.params) ? statusKeys(data.params) : [];
    return { kind: method, src, keys };
  }
  if (
    (typeof data.id === 'number' || typeof data.id === 'string') &&
    ('result' in data || 'error' in data)
  ) {
    const error = isObject(data.error) ? String(data.error.message ?? data.error.code) : undefined;
    return { kind: 'response', src, id: data.id, error, keys: [] };
  }
  return { kind: 'other', src, keys: [] };
}

/** The fields a NotifyStatus changed: {"switch:0":{"apower":12}} → ["switch:0.apower"]. */
export function statusKeys(params: Record<string, unknown>): string[] {
  const keys: string[] = [];
  for (const [component, value] of Object.entries(params)) {
    if (component === 'ts') continue;
    if (isObject(value)) for (const field of Object.keys(value)) keys.push(`${component}.${field}`);
    else keys.push(component);
  }
  return keys.sort();
}
