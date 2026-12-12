// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Temporary Worker `ws-probe` (server/ws-probe/wrangler.toml): tests the Shelly's
 * outbound WebSocket before the app uses it (docs/shelly.md, «Teste do
 * WebSocket de saída»). Not part of the app; deleted after the test.
 *
 *   GET  /ws?token=… or /ws/<token>  the plug connects here (Ws.SetConfig)
 *   POST /switch {"on":true|false}   sends Switch.Set over the socket (admin)
 *   GET  /stats                      what was counted (admin)
 *
 * One Durable Object (SQLite, the only kind on the free plan) holds the socket
 * with the Hibernation API: no duration is billed while it waits. It counts
 * frames by kind and the names of the status fields that changed; values
 * (power, voltage) are read and dropped, never stored. The current hour's counts
 * live in the socket's attachment (survives hibernation, no storage write) and
 * go to SQLite once an hour, so the free 100 000 rows written a day are safe
 * whatever the plug sends.
 */
import { classify, safeEqual, tokenFrom, type FrameKind } from './frames';

// Minimal Workers runtime types (the repository has no @cloudflare/workers-types).
interface SqlCursor {
  toArray(): Record<string, unknown>[];
}
interface DurableObjectState {
  storage: { sql: { exec(query: string, ...bindings: unknown[]): SqlCursor } };
  acceptWebSocket(ws: WebSocket): void;
  getWebSockets(): WebSocket[];
}
interface HibernatableWebSocket extends WebSocket {
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}
interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}
interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}
declare const WebSocketPair: new () => { 0: WebSocket; 1: WebSocket };

export interface Env {
  PROBE: DurableObjectNamespace;
  /** The plug's token in the URL (wrangler secret put PROBE_TOKEN). */
  PROBE_TOKEN: string;
  /** For /switch and /stats (wrangler secret put PROBE_ADMIN). */
  PROBE_ADMIN: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });

function isAdmin(request: Request, env: Env): boolean {
  const header = request.headers.get('authorization') ?? '';
  return header.startsWith('Bearer ') && safeEqual(header.slice(7), env.PROBE_ADMIN ?? '');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const stub = env.PROBE.get(env.PROBE.idFromName('probe'));
    if (url.pathname === '/ws' || url.pathname.startsWith('/ws/')) {
      const found = tokenFrom(url);
      if (!found || !safeEqual(found.token, env.PROBE_TOKEN ?? '')) {
        return new Response('forbidden', { status: 403 });
      }
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('expected a WebSocket', { status: 426 });
      }
      const headers = new Headers(request.headers);
      headers.set('x-probe-via', found.via);
      // The token stays out of the object: only the path goes in.
      return stub.fetch(new Request('https://probe/connect', { headers }));
    }
    if (url.pathname === '/switch' || url.pathname === '/stats') {
      if (!isAdmin(request, env)) return new Response('forbidden', { status: 403 });
      return stub.fetch(new Request(`https://probe${url.pathname}`, request));
    }
    return new Response('not found', { status: 404 });
  },
};

interface Live {
  connectedAt: number;
  via: string;
  src?: string;
  hour: number;
  counts: Partial<Record<FrameKind, [number, number]>>;
  keys: Record<string, number>;
  minute: number;
  minuteCount: number;
  peakPerMinute: number;
}

const HOUR = 3_600_000;
const MINUTE = 60_000;
const SWITCH_TIMEOUT_MS = 10_000;

export class Probe {
  private readonly state: DurableObjectState;
  private readonly sql: DurableObjectState['storage']['sql'];
  private readonly pending = new Map<number, (frame: ReturnType<typeof classify>) => void>();

  constructor(state: DurableObjectState) {
    this.state = state;
    this.sql = state.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS hours (
      hour INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL, bytes INTEGER NOT NULL,
      PRIMARY KEY (hour, kind))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS peaks (
      hour INTEGER PRIMARY KEY, per_minute INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS keys (
      hour INTEGER NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (hour, key))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS connections (
      ts INTEGER NOT NULL, event TEXT NOT NULL, detail TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS switches (
      ts INTEGER NOT NULL, on_ INTEGER NOT NULL, latency_ms INTEGER, result TEXT)`);
  }

  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/connect') return this.connect(request.headers.get('x-probe-via') ?? '?');
    if (pathname === '/switch' && request.method === 'POST') return this.switch(request);
    if (pathname === '/stats') return json(this.stats());
    return new Response('not found', { status: 404 });
  }

  private connect(via: string): Response {
    const now = Date.now();
    // One plug: a new connection replaces an old one left half-open.
    for (const old of this.state.getWebSockets()) {
      const live = this.flush(old as HibernatableWebSocket, now);
      // The plug opened a new socket without closing this one (Wi-Fi drop, its restart).
      const age = Math.round((now - live.connectedAt) / 1000);
      this.sql.exec(
        'INSERT INTO connections (ts, event, detail) VALUES (?, ?, ?)',
        now,
        'replaced',
        `open ${age} s, last message in minute ${new Date(live.minute * MINUTE).toISOString()}`,
      );
      old.close(1000, 'replaced');
    }
    const pair = new WebSocketPair();
    const server = pair[1] as HibernatableWebSocket;
    this.state.acceptWebSocket(server);
    const live: Live = {
      connectedAt: now,
      via,
      hour: Math.floor(now / HOUR),
      counts: {},
      keys: {},
      minute: Math.floor(now / MINUTE),
      minuteCount: 0,
      peakPerMinute: 0,
    };
    server.serializeAttachment(live);
    this.sql.exec('INSERT INTO connections (ts, event, detail) VALUES (?, ?, ?)', now, 'open', via);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const socket = ws as HibernatableWebSocket;
    const now = Date.now();
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    const frame = classify(text);
    let live = socket.deserializeAttachment() as Live;
    if (Math.floor(now / HOUR) !== live.hour) live = this.flush(socket, now);
    const [n, bytes] = live.counts[frame.kind] ?? [0, 0];
    live.counts[frame.kind] = [n + 1, bytes + text.length];
    for (const key of frame.keys) live.keys[key] = (live.keys[key] ?? 0) + 1;
    const minute = Math.floor(now / MINUTE);
    live.minuteCount = minute === live.minute ? live.minuteCount + 1 : 1;
    live.minute = minute;
    live.peakPerMinute = Math.max(live.peakPerMinute, live.minuteCount);
    if (frame.src && !live.src) live.src = frame.src;
    socket.serializeAttachment(live);
    if (frame.kind === 'response' && typeof frame.id === 'number') {
      this.pending.get(frame.id)?.(frame);
      this.pending.delete(frame.id);
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    this.closed(ws, `close ${code} ${reason}`);
  }

  webSocketError(ws: WebSocket, error: unknown): void {
    this.closed(ws, `error ${String(error)}`);
  }

  private closed(ws: WebSocket, detail: string): void {
    try {
      this.flush(ws as HibernatableWebSocket);
    } catch {
      // A socket closed before its attachment was written: nothing to keep.
    }
    this.sql.exec(
      'INSERT INTO connections (ts, event, detail) VALUES (?, ?, ?)',
      Date.now(),
      'close',
      detail,
    );
  }

  /** Writes the attachment's hour to SQLite and starts a new one. */
  private flush(socket: HibernatableWebSocket, now = Date.now()): Live {
    const live = socket.deserializeAttachment() as Live | null;
    if (!live) throw new Error('socket without attachment');
    for (const [kind, [n, bytes]] of Object.entries(live.counts)) {
      this.sql.exec(
        `INSERT INTO hours (hour, kind, n, bytes) VALUES (?, ?, ?, ?)
         ON CONFLICT (hour, kind) DO UPDATE SET n = n + excluded.n, bytes = bytes + excluded.bytes`,
        live.hour,
        kind,
        n,
        bytes,
      );
    }
    for (const [key, n] of Object.entries(live.keys)) {
      this.sql.exec(
        `INSERT INTO keys (hour, key, n) VALUES (?, ?, ?)
         ON CONFLICT (hour, key) DO UPDATE SET n = n + excluded.n`,
        live.hour,
        key,
        n,
      );
    }
    if (live.peakPerMinute > 0) {
      this.sql.exec(
        `INSERT INTO peaks (hour, per_minute) VALUES (?, ?)
         ON CONFLICT (hour) DO UPDATE SET per_minute = MAX(per_minute, excluded.per_minute)`,
        live.hour,
        live.peakPerMinute,
      );
    }
    const next: Live = {
      ...live,
      hour: Math.floor(now / HOUR),
      counts: {},
      keys: {},
      minuteCount: 0,
      peakPerMinute: 0,
    };
    socket.serializeAttachment(next);
    return next;
  }

  private async switch(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => null)) as { on?: unknown } | null;
    if (typeof body?.on !== 'boolean')
      return json({ error: 'body must be {"on": true|false}' }, 400);
    const [socket] = this.state.getWebSockets();
    if (!socket) return json({ error: 'the plug is not connected' }, 409);
    const id = Date.now();
    const answered = new Promise<ReturnType<typeof classify> | null>((resolve) => {
      this.pending.set(id, resolve);
      setTimeout(() => resolve(null), SWITCH_TIMEOUT_MS);
    });
    const sent = performance.now();
    socket.send(
      JSON.stringify({
        id,
        src: 'wattometro-probe',
        method: 'Switch.Set',
        params: { id: 0, on: body.on },
      }),
    );
    const frame = await answered;
    this.pending.delete(id);
    const latency = frame ? Math.round(performance.now() - sent) : null;
    const result = frame ? (frame.error ?? 'ok') : 'timeout';
    this.sql.exec(
      'INSERT INTO switches (ts, on_, latency_ms, result) VALUES (?, ?, ?, ?)',
      id,
      body.on ? 1 : 0,
      latency,
      result,
    );
    return json({ on: body.on, latency_ms: latency, result }, frame ? 200 : 504);
  }

  private stats() {
    const sockets = this.state.getWebSockets() as HibernatableWebSocket[];
    const live = sockets.map((s) => s.deserializeAttachment() as Live);
    const hours = this.sql
      .exec('SELECT hour, kind, n, bytes FROM hours ORDER BY hour, kind')
      .toArray();
    for (const l of live) {
      for (const [kind, [n, bytes]] of Object.entries(l.counts))
        hours.push({ hour: l.hour, kind, n, bytes, live: true });
    }
    const iso = (ms: number) => new Date(ms).toISOString();
    const byHour = new Map<number, Record<string, unknown>>();
    for (const row of hours) {
      const hour = Number(row.hour);
      const entry = byHour.get(hour) ?? { hour: iso(hour * HOUR), total: 0 };
      entry[String(row.kind)] = Number(row.n) + Number(entry[String(row.kind)] ?? 0);
      entry.total = Number(entry.total) + Number(row.n);
      entry.bytes = Number(entry.bytes ?? 0) + Number(row.bytes);
      byHour.set(hour, entry);
    }
    for (const row of this.sql.exec('SELECT hour, per_minute FROM peaks').toArray()) {
      const entry = byHour.get(Number(row.hour));
      if (entry) entry.peakPerMinute = row.per_minute;
    }
    for (const l of live) {
      const entry = byHour.get(l.hour);
      if (entry) entry.peakPerMinute = Math.max(Number(entry.peakPerMinute ?? 0), l.peakPerMinute);
    }
    const perHour = [...byHour.entries()].sort(([a], [b]) => a - b).map(([, e]) => e);
    const last24 = perHour.slice(-24);
    const messages24h = last24.reduce((sum, e) => sum + Number(e.total), 0);
    const keyRows = this.sql.exec('SELECT key, SUM(n) AS n FROM keys GROUP BY key').toArray();
    const keys: Record<string, number> = {};
    for (const row of keyRows) keys[String(row.key)] = Number(row.n);
    for (const l of live)
      for (const [key, n] of Object.entries(l.keys)) keys[key] = (keys[key] ?? 0) + n;
    return {
      connected: live.map((l) => ({ since: iso(l.connectedAt), via: l.via, device: l.src })),
      last24Hours: {
        hours: last24.length,
        messages: messages24h,
        // Incoming messages bill at 20:1; outgoing ones and pings are free.
        requestsBilled: Math.ceil(messages24h / 20),
      },
      changedFields: Object.fromEntries(Object.entries(keys).sort(([, a], [, b]) => b - a)),
      perHour,
      connections: this.sql
        .exec('SELECT ts, event, detail FROM connections ORDER BY ts DESC LIMIT 50')
        .toArray()
        .map((r) => ({ at: iso(Number(r.ts)), event: r.event, detail: r.detail })),
      switches: this.sql
        .exec('SELECT ts, on_, latency_ms, result FROM switches ORDER BY ts DESC LIMIT 50')
        .toArray()
        .map((r) => ({
          at: iso(Number(r.ts)),
          on: r.on_ === 1,
          latencyMs: r.latency_ms,
          result: r.result,
        })),
    };
  }
}
