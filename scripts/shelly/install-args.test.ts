// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { parseArgs, scriptKind } from './install-args';

describe('pnpm shelly:install options', () => {
  it('takes a host, the variable with the token, and per-second values off', () => {
    expect(parseArgs([])).toEqual({ seconds: true });
    expect(
      parseArgs([
        '--',
        '--host',
        '192.168.1.57',
        '--token-var',
        'SHELLY_TOKEN_HEATER',
        '--no-seconds',
      ]),
    ).toEqual({ host: '192.168.1.57', tokenVar: 'SHELLY_TOKEN_HEATER', seconds: false });
  });

  it('refuses an unknown option or a missing value', () => {
    expect(() => parseArgs(['--token', 'wm1_x'])).toThrow();
    expect(() => parseArgs(['--host'])).toThrow();
    expect(() => parseArgs(['--host', '--no-seconds'])).toThrow();
  });
});

describe('the script a Shelly takes', () => {
  it('follows its components', () => {
    expect(scriptKind({ 'em1:0': {}, 'em1:1': {}, 'switch:0': { output: false } })).toBe('meter');
    expect(scriptKind({ 'switch:0': { output: true, apower: 0, voltage: 232 } })).toBe('plug');
    // A relay without metering has nothing to send.
    expect(scriptKind({ 'switch:0': { output: true } })).toBeNull();
  });
});
