// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The plugs' fast channel on Cloudflare (link.ts): one Durable Object per
 * household (SQLite class, the only kind on the free plan; it stores nothing)
 * holds its plugs' WebSockets with the Hibernation API, each tagged with its
 * device id, so no duration is billed while they wait. A plug's new socket
 * replaces its old one. From the frames it reads only the relay, and writes
 * it to D1 when the plug says it changed (its button, or an order); the
 * measurements in them are dropped, never stored nor logged.
 *
 * Measured with the temporary probe (docs/shelly.md, "Teste do WebSocket de
 * saída"): ~2 frames a minute per plug, ~154 billed requests a day; the
 * channel drops ~6 times a day and the plug is back in 6–30 s.
 */
import { d1, type D1Like } from '../db';
import { setRelayOn } from '../repo/devices';
import { readFrame, switchRequest } from './frames';
import { LINK_TIMEOUT_MS, type LinkResult, type PlugLink } from './link';

// Minimal Workers runtime types (the repository has no @cloudflare/workers-types).
export interface DurableObjectState {
  acceptWebSocket(ws: WebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): WebSocket[];
  getTags(ws: WebSocket): string[];
}
interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}
export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}
declare const WebSocketPair: new () => { 0: WebSocket; 1: WebSocket };

export interface LinkEnv {
  DB: D1Like;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** The device a socket belongs to (its tag). */
const DEVICE_HEADER = 'x-device-id';

export class PlugLinks {
  private readonly state: DurableObjectState;
  private readonly env: LinkEnv;
  /** Orders waiting for the plug's answer, by request id (only while a request runs). */
  private readonly pending = new Map<number, (result: LinkResult) => void>();
  private nextId = Date.now();

  constructor(state: DurableObjectState, env: LinkEnv) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const deviceId = request.headers.get(DEVICE_HEADER);
    if (!deviceId) return json({ error: 'invalid_request' }, 400);
    if (pathname === '/connect') return this.connect(deviceId);
    if (pathname === '/switch' && request.method === 'POST') {
      const body = (await request.json().catch(() => null)) as { on?: unknown } | null;
      if (typeof body?.on !== 'boolean') return json({ error: 'invalid_request' }, 400);
      return json({ result: await this.switch(deviceId, body.on) });
    }
    return json({ error: 'not_found' }, 404);
  }

  private connect(deviceId: string): Response {
    // A new socket from the same plug: the old one was left half-open.
    for (const old of this.state.getWebSockets(deviceId)) {
      try {
        old.close(1000, 'replaced');
      } catch {
        // Already gone.
      }
    }
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1], [deviceId]);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }

  private switch(deviceId: string, on: boolean): Promise<LinkResult> {
    const sockets = this.state.getWebSockets(deviceId);
    const socket = sockets.at(-1);
    if (!socket) return Promise.resolve('offline');
    const id = ++this.nextId;
    return new Promise<LinkResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve('timeout');
      }, LINK_TIMEOUT_MS);
      this.pending.set(id, (result) => {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(result);
      });
      try {
        socket.send(switchRequest(id, on));
      } catch {
        this.pending.get(id)?.('offline');
      }
    });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    const frame = readFrame(text);
    if (frame.kind === 'response' && frame.id !== undefined) {
      this.pending.get(frame.id)?.(frame.error === undefined ? 'done' : 'refused');
      return;
    }
    if (frame.relay) {
      const [deviceId] = this.state.getTags(ws);
      if (deviceId) await setRelayOn(d1(this.env.DB), deviceId, frame.relay.on);
    }
  }

  webSocketClose(ws: WebSocket): void {
    try {
      ws.close();
    } catch {
      // Already closed.
    }
  }

  webSocketError(): void {
    // The plug opens a new socket by itself.
  }
}

/** The PlugLink of the `api` Worker: a household's object, by its id. */
export function durablePlugLink(namespace: DurableObjectNamespace): PlugLink {
  const stub = (householdId: string) => namespace.get(namespace.idFromName(householdId));
  return {
    connect(householdId, deviceId, request) {
      const headers = new Headers(request.headers);
      headers.set(DEVICE_HEADER, deviceId);
      // The token stays out of the object: only the device's id goes in.
      return stub(householdId).fetch(new Request('https://link/connect', { headers }));
    },
    async switch(householdId, deviceId, on) {
      try {
        const response = await stub(householdId).fetch(
          new Request('https://link/switch', {
            method: 'POST',
            headers: { [DEVICE_HEADER]: deviceId, 'content-type': 'application/json' },
            body: JSON.stringify({ on }),
          }),
        );
        if (!response.ok) return 'offline';
        const { result } = (await response.json()) as { result: LinkResult };
        return result;
      } catch {
        return 'offline';
      }
    },
  };
}
