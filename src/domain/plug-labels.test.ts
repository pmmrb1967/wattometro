// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { closePlugged, labelOfUse, pluggedAt, PLUGGED_WAIT_S, type PlugLabel } from './plug-labels';

const toaster: PlugLabel = {
  id: 'a',
  deviceId: 'c',
  kind: 'plugged',
  start: 1000,
  end: 5000,
  label: 'Tostadeira',
  signature: null,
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
  it('names a use after what was said plugged in during it, the latest said', () => {
    expect(labelOfUse([toaster, mixer], 'c', { start: 1200, end: 1500 })?.label).toBe('Tostadeira');
    // Said while the use went on: that use's name.
    expect(labelOfUse([toaster], 'c', { start: 900, end: 1500 })?.label).toBe('Tostadeira');
    expect(labelOfUse([toaster, mixer], 'c', { start: 4900, end: 5200 })?.label).toBe('Batedeira');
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
    expect(labelOfUse([toaster], 'c', { start: 500, end: 1000 })).toBeNull();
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

describe('closePlugged', () => {
  const said: PlugLabel = { ...mixer, start: 10_000 };
  const plug = (uses: { start: number; end: number }[], until: number) => [
    { deviceId: 'c', uses, until, gapS: 60 },
  ];

  it('ends what was said with the next use', () => {
    const [closed] = closePlugged([said], plug([{ start: 10_300, end: 10_500 }], 20_000));
    expect(closed?.end).toBe(10_500);
    // The use after it is nobody's: the user swapped the mixer for something else.
    expect(labelOfUse([closed!], 'c', { start: 11_000, end: 11_200 })).toBeNull();
  });

  it('ends it with the use going on when it was said', () => {
    expect(closePlugged([said], plug([{ start: 9_900, end: 10_400 }], 20_000))[0]?.end).toBe(
      10_400,
    );
  });

  it('keeps it open while its use goes on, or while waiting for one', () => {
    expect(closePlugged([said], plug([{ start: 10_300, end: 10_500 }], 10_540))[0]).toBe(said);
    expect(closePlugged([said], plug([], 10_000 + 3600))[0]).toBe(said);
  });

  it('forgets it when no use came within the wait', () => {
    const expires = said.start + PLUGGED_WAIT_S;
    expect(closePlugged([said], plug([], expires + 60))[0]?.end).toBe(expires);
    expect(
      closePlugged([said], plug([{ start: expires + 10, end: expires + 400 }], expires + 900))[0]
        ?.end,
    ).toBe(expires);
  });

  it('never ends it later than the user did, and leaves other plugs alone', () => {
    expect(closePlugged([toaster], plug([{ start: 1100, end: 9000 }], 20_000))[0]?.end).toBe(5000);
    expect(closePlugged([said], [{ deviceId: 'q', uses: [], until: 99_999, gapS: 60 }])[0]).toBe(
      said,
    );
    expect(closePlugged([named], plug([], 99_999))[0]).toBe(named);
  });
});
