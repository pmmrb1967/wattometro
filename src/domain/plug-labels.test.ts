// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { labelOfUse, pluggedAt, type PlugLabel } from './plug-labels';

const toaster: PlugLabel = {
  id: 'a',
  deviceId: 'c',
  kind: 'plugged',
  start: 1000,
  end: 5000,
  label: 'Tostadeira',
};
const mixer: PlugLabel = { ...toaster, id: 'b', start: 5000, end: null, label: 'Batedeira' };
const named: PlugLabel = {
  ...toaster,
  id: 'n',
  kind: 'use',
  start: 2000,
  end: 2300,
  label: 'Grelhador',
};

describe('labelOfUse', () => {
  it('names a use after what was plugged in when it started', () => {
    expect(labelOfUse([toaster, mixer], 'c', { start: 1200, end: 1500 })?.label).toBe('Tostadeira');
    expect(labelOfUse([toaster, mixer], 'c', { start: 4900, end: 5200 })?.label).toBe('Tostadeira');
    expect(labelOfUse([toaster, mixer], 'c', { start: 9000, end: 9100 })?.label).toBe('Batedeira');
  });

  it('prefers a use the user named, the one overlapping most', () => {
    const other = { ...named, id: 'o', start: 2250, end: 2400, label: 'Outro' };
    expect(labelOfUse([toaster, named, other], 'c', { start: 2010, end: 2290 })?.label).toBe(
      'Grelhador',
    );
  });

  it('says nothing for another plug, before anything was said, or for a use not overlapping', () => {
    expect(labelOfUse([toaster], 'q', { start: 1200, end: 1500 })).toBeNull();
    expect(labelOfUse([toaster], 'c', { start: 500, end: 900 })).toBeNull();
    expect(labelOfUse([named], 'c', { start: 2300, end: 2400 })).toBeNull();
  });
});

describe('pluggedAt', () => {
  it('is the latest said that covers the moment', () => {
    expect(pluggedAt([toaster, mixer], 'c', 4999)?.label).toBe('Tostadeira');
    expect(pluggedAt([toaster, mixer], 'c', 5000)?.label).toBe('Batedeira');
    expect(pluggedAt([toaster, mixer], 'c', 999)).toBeNull();
    expect(pluggedAt([named], 'c', 2100)).toBeNull();
  });
});
