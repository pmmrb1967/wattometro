// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { readFrame, switchRequest } from './frames';

describe('readFrame', () => {
  it('reads an answer to an order, and a refusal', () => {
    expect(readFrame('{"id":7,"src":"shellyplugmg3-x","result":{"was_on":false}}')).toEqual({
      kind: 'response',
      id: 7,
    });
    expect(readFrame('{"id":8,"error":{"code":-103,"message":"Invalid argument"}}')).toEqual({
      kind: 'response',
      id: 8,
      error: 'Invalid argument',
    });
  });

  it('reads the relay from a status, and drops the measurements', () => {
    // As the plug sent it when its button was pressed (2026-12-13).
    const button =
      '{"src":"shellyplugmg3-x","method":"NotifyStatus","params":{"ts":1.8e9,"switch:0":{"id":0,"output":true,"source":"button"}}}';
    expect(readFrame(button)).toEqual({ kind: 'status', relay: { on: true, source: 'button' } });
    const minute =
      '{"method":"NotifyStatus","params":{"switch:0":{"id":0,"apower":1402.1,"voltage":229.1}}}';
    expect(readFrame(minute)).toEqual({ kind: 'status' });
  });

  it('ignores what it does not know', () => {
    expect(readFrame('not json')).toEqual({ kind: 'other' });
    expect(readFrame('[1]')).toEqual({ kind: 'other' });
    expect(readFrame('{"method":"NotifyFullStatus","params":{}}')).toEqual({ kind: 'other' });
  });
});

describe('switchRequest', () => {
  it('is a Switch.Set for the relay with the id to answer', () => {
    expect(JSON.parse(switchRequest(9, false))).toEqual({
      id: 9,
      src: 'wattometro',
      method: 'Switch.Set',
      params: { id: 0, on: false },
    });
  });
});
