// SPDX-License-Identifier: AGPL-3.0-or-later
/** The household's Durable Object, with fake sockets: replacing, ordering, the relay. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlugLinks, type DurableObjectState } from './durable';
import { LINK_TIMEOUT_MS } from './link';

class FakeSocket {
  sent: string[] = [];
  closed = false;
  send(text: string) {
    if (this.closed) throw new Error('closed');
    this.sent.push(text);
  }
  close() {
    this.closed = true;
  }
}

/** The runtime's WebSocketPair: the server side is what the object accepts. */
let made: FakeSocket[] = [];
vi.stubGlobal(
  'WebSocketPair',
  class {
    0 = new FakeSocket();
    1 = new FakeSocket();
    constructor() {
      made.push(this[1]);
    }
  },
);

let tags: Map<FakeSocket, string[]>;
let writes: unknown[][];
let links: PlugLinks;

beforeEach(() => {
  made = [];
  tags = new Map();
  writes = [];
  const state: DurableObjectState = {
    acceptWebSocket: (ws, list) => tags.set(ws as unknown as FakeSocket, list ?? []),
    getWebSockets: (tag) =>
      [...tags.entries()]
        .filter(([socket, list]) => !socket.closed && (tag === undefined || list.includes(tag)))
        .map(([socket]) => socket as unknown as WebSocket),
    getTags: (ws) => tags.get(ws as unknown as FakeSocket) ?? [],
  };
  const DB = {
    prepare: (query: string) => ({
      bind: (...params: unknown[]) => ({
        run: () => {
          writes.push([query, ...params]);
          return Promise.resolve({ meta: { changes: 1 } });
        },
      }),
    }),
  };
  links = new PlugLinks(state, { DB } as never);
});

const request = (path: string, deviceId: string, body?: unknown) =>
  new Request(`https://link${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-device-id': deviceId },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

/** 101 needs the runtime; here the Response constructor refuses it, so it is caught. */
async function connect(deviceId: string) {
  await links.fetch(request('/connect', deviceId)).catch(() => undefined);
  return made.at(-1)!;
}

describe('PlugLinks', () => {
  it('sends an order to the plug and answers when it says it switched', async () => {
    const plug = await connect('q');
    const pending = links.fetch(request('/switch', 'q', { on: false }));
    await vi.waitFor(() => expect(plug.sent).toHaveLength(1));
    const sent = JSON.parse(plug.sent[0]!) as { id: number; method: string; params: unknown };
    expect(sent).toMatchObject({ method: 'Switch.Set', params: { id: 0, on: false } });
    await links.webSocketMessage(plug as never, JSON.stringify({ id: sent.id, result: {} }));
    expect(await (await pending).json()).toEqual({ result: 'done' });
  });

  it('says offline for a plug without a channel, and timeout when it does not answer', async () => {
    expect(await (await links.fetch(request('/switch', 'q', { on: true }))).json()).toEqual({
      result: 'offline',
    });
    vi.useFakeTimers();
    try {
      await connect('q');
      const pending = links.fetch(request('/switch', 'q', { on: true }));
      await vi.advanceTimersByTimeAsync(LINK_TIMEOUT_MS + 1);
      expect(await (await pending).json()).toEqual({ result: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes the old socket of a plug that connects again, and keeps the others', async () => {
    const first = await connect('q');
    const kitchen = await connect('c');
    const second = await connect('q');
    expect([first.closed, kitchen.closed, second.closed]).toEqual([true, false, false]);
  });

  it('writes the relay when the plug says it changed, and nothing for a measurement', async () => {
    const plug = await connect('q');
    await links.webSocketMessage(
      plug as never,
      '{"method":"NotifyStatus","params":{"switch:0":{"apower":12.5}}}',
    );
    expect(writes).toEqual([]);
    await links.webSocketMessage(
      plug as never,
      '{"method":"NotifyStatus","params":{"switch:0":{"output":false,"source":"button"}}}',
    );
    expect(writes).toEqual([['UPDATE devices SET relay_on = ? WHERE id = ?', 0, 'q']]);
  });
});
