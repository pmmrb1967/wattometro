// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { followUse, NO_USE, type LeftOnState } from './plug-left-on';

const T = 1_790_000_040 - (1_790_000_040 % 60);
const min = (n: number) => T + n * 60;
/** Minutes from..to (inclusive) at `watts`. */
const run = (from: number, to: number, watts: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ ts: min(from + i), avgW: watts }));
/** The Cron every 5 minutes, each run reading the last 20 minutes. */
function cron(minutes: { ts: number; avgW: number }[], until: number, afterMin: number) {
  let state: LeftOnState = NO_USE;
  const told: { at: number; since: number; powerW: number }[] = [];
  for (let at = 5; at <= until; at += 5) {
    const now = min(at) + 30;
    const seen = minutes.filter((m) => m.ts <= min(at - 1) && m.ts >= now - 20 * 60);
    const result = followUse(state, seen, now, afterMin);
    state = result.state;
    if (result.tell) told.push({ at, ...result.tell });
  }
  return { state, told };
}

describe('followUse', () => {
  it('tells a use once it has lasted the time chosen, and only once', () => {
    const { told } = cron(run(0, 200, 1400), 200, 60);
    expect(told).toEqual([{ at: 60, since: min(0), powerW: 1400 }]);
  });

  it("keeps the thermostat's pauses inside the use", () => {
    // 20 minutes on, 10 off, for 3 hours.
    const minutes = Array.from({ length: 6 }, (_, k) => run(k * 30, k * 30 + 19, 1400)).flat();
    expect(cron(minutes, 180, 120).told.map((item) => item.since)).toEqual([min(0)]);
  });

  it('starts again after a long pause, and tells the new use', () => {
    const minutes = [...run(0, 70, 1400), ...run(120, 200, 1400)];
    expect(cron(minutes, 200, 60).told.map((item) => item.since)).toEqual([min(0), min(120)]);
  });

  it('says nothing of a use shorter than the time chosen, or under 30 W', () => {
    expect(cron(run(0, 50, 1400), 200, 60).told).toEqual([]);
    expect(cron(run(0, 200, 20), 200, 60).told).toEqual([]);
  });

  it('forgets the use after a long pause', () => {
    expect(cron(run(0, 40, 1400), 200, 60).state).toEqual({ since: null, last: null, told: null });
  });

  it('does not tell a use whose minutes stopped coming (the plug offline)', () => {
    const state = { since: min(0), last: min(30), told: null };
    expect(followUse(state, [], min(55), 30).tell).toBeNull();
  });
});
