// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { classify, safeEqual, statusKeys, tokenFrom } from './frames';

describe('tokenFrom', () => {
  it('reads the token from the query or the path', () => {
    expect(tokenFrom(new URL('https://x/ws?token=abc'))).toEqual({ token: 'abc', via: 'query' });
    expect(tokenFrom(new URL('https://x/ws/abc'))).toEqual({ token: 'abc', via: 'path' });
  });
  it('refuses other paths and an empty token', () => {
    expect(tokenFrom(new URL('https://x/ws'))).toBeNull();
    expect(tokenFrom(new URL('https://x/ws?token='))).toBeNull();
    expect(tokenFrom(new URL('https://x/other?token=abc'))).toBeNull();
    expect(tokenFrom(new URL('https://x/ws/a/b'))).toBeNull();
  });
});

describe('safeEqual', () => {
  it('compares whole strings', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'ab')).toBe(false);
    expect(safeEqual('', '')).toBe(false);
  });
});

describe('classify', () => {
  it('names notifications and keeps only the changed field names', () => {
    const frame = classify(
      JSON.stringify({
        src: 'shellyplugmg3-1',
        dst: 'ws',
        method: 'NotifyStatus',
        params: { ts: 1, 'switch:0': { id: 0, apower: 1425.3, current: 6.3 } },
      }),
    );
    expect(frame).toEqual({
      kind: 'NotifyStatus',
      src: 'shellyplugmg3-1',
      keys: ['switch:0.apower', 'switch:0.current', 'switch:0.id'],
    });
    expect(classify('{"src":"d","method":"NotifyFullStatus","params":{}}').kind).toBe(
      'NotifyFullStatus',
    );
    expect(classify('{"src":"d","method":"NotifyEvent","params":{}}').kind).toBe('NotifyEvent');
  });
  it('recognises the answer to a request, with or without an error', () => {
    expect(classify('{"id":7,"src":"d","dst":"p","result":{"was_on":false}}')).toEqual({
      kind: 'response',
      src: 'd',
      id: 7,
      error: undefined,
      keys: [],
    });
    expect(classify('{"id":8,"src":"d","error":{"code":401,"message":"Unauthorized"}}').error).toBe(
      'Unauthorized',
    );
  });
  it('does not fail on anything else', () => {
    expect(classify('not json').kind).toBe('other');
    expect(classify('[1]').kind).toBe('other');
    expect(classify('{"method":"Other"}').kind).toBe('other');
  });
});

describe('statusKeys', () => {
  it('lists component fields, or the component when it is not an object', () => {
    expect(statusKeys({ ts: 1, sys: { uptime: 3 }, wifi: null })).toEqual(['sys.uptime', 'wifi']);
  });
});
