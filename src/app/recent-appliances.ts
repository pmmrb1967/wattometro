// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The named appliances over the last whole days (src/nilm/recent.ts), from
 * each day's cycles kept on the server (nilm-days.ts) or, for the days not
 * there yet, its per-second values (seconds-cache.ts) analysed as "Ao segundo"
 * does, then kept. Shared by the card on "Consumo" and the AI's
 * get_appliances; the latest result is remembered for the same days,
 * appliances and tariffs, so neither works it out twice.
 */
import { addDays } from '../domain/consumption';
import { tariffOn, type Tariff } from '../domain/tariff';
import type { PlugLabel } from '../domain/plug-labels';
import { lisbonDayLength, startOfLisbonDay, type LocalDate } from '../lib/time';
import { classify, type Appliance } from '../nilm/appliances';
import { analyseDay, nameDay, type DayAnalysis } from '../nilm/day';
import {
  checkDay,
  closeByTraces,
  assignedPlugs,
  plugOwners,
  plugUsePeaks,
  renameByPlugs,
  withPlugged,
  tallyByLabel,
  type PlugDay,
  type PlugTally,
  type PlugTrace,
} from '../nilm/plug-check';
import {
  RECENT_DAYS,
  recentAppliances,
  type RecentAppliances,
  type RecentDay,
} from '../nilm/recent';
import { nameByPlugLabels, plugLessons } from '../nilm/plug-lessons';
import { decodeSecondsRecords } from '../nilm/series';
import { fetchPlugLabels, type Device } from './api';
import { learnFromPlugs } from './plug-learning';
import { keepAnalyses, storedAnalyses } from './nilm-days';
import { loadPlugTraces } from './plug-traces';
import { loadDaySeconds } from './seconds-cache';

export interface RecentInput {
  householdId: string;
  meter: string;
  today: LocalDate;
  /** The first day with the Shelly's values; null when unknown. */
  shellyFrom: LocalDate | null;
  tariffs: readonly Tariff[] | null;
  appliances: readonly Appliance[];
  /**
   * The plugs' and circuits' meters (plugMeters, plug-traces.ts) and the
   * devices: their uses name the cycles they saw (renameByPlugs). Empty: none.
   */
  plugs: readonly string[];
  devices: readonly Device[];
}

/** The summary, each counted day's analysis, and what the plugs said of each appliance. */
export interface RecentDays {
  recent: RecentAppliances;
  analyses: DayAnalysis[];
  /** By labelKey (tallyByLabel); empty without plugs. */
  tallies: Map<string, PlugTally>;
}

let latest: { key: string; result: Promise<RecentDays | null> } | null = null;

const keyOf = (input: RecentInput) =>
  JSON.stringify([
    input.householdId,
    input.meter,
    input.today,
    input.shellyFrom,
    input.tariffs,
    input.appliances,
    input.plugs,
    input.devices.map((device) => [device.id, device.applianceLabels]),
  ]);

/** Lets the page draw between days (each takes a moment to analyse). */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

async function load(input: RecentInput): Promise<RecentDays | null> {
  const wanted: LocalDate[] = [];
  for (let back = 1; back <= RECENT_DAYS; back++) {
    const day = addDays(input.today, -back);
    if (input.shellyFrom && day < input.shellyFrom) break;
    wanted.push(day);
  }
  if (wanted.length === 0) {
    return { recent: recentAppliances([]), analyses: [], tallies: new Map() };
  }
  // The days already worked out (on any device) are not read again from their seconds.
  const stored = await storedAnalyses(
    input.meter,
    wanted.at(-1) as LocalDate,
    wanted[0] as LocalDate,
  );
  const worked: DayAnalysis[] = [];
  const analyses: DayAnalysis[] = [];
  for (const day of wanted) {
    let analysis = stored.get(day);
    if (!analysis) {
      const outcome = await loadDaySeconds(input.householdId, input.meter, day);
      if (!outcome.ok) return null;
      analysis = analyseDay(decodeSecondsRecords(outcome.records), day);
      worked.push(analysis);
      await breathe();
    }
    analyses.push(analysis);
  }
  // Best effort: a failed save only means working the day out again next time.
  if (worked.length > 0) void keepAnalyses(input.meter, worked);

  // What the plugs saw over all the days decides what is on each (plugOwners);
  // then each day's cycles they saw take that name.
  const plugDays: PlugDay[] = [];
  const allTraces: PlugTrace[] = [];
  for (const analysis of analyses) {
    const traces =
      input.plugs.length > 0
        ? await loadPlugTraces(input.householdId, input.plugs, input.devices, analysis.day)
        : [];
    allTraces.push(...traces);
    plugDays.push({
      cycles: analysis.cycles,
      names: classify(analysis.cycles, input.appliances),
      byCycle: traces.length > 0 ? checkDay(analysis.cycles, traces).byCycle : new Map(),
    });
  }
  const owners = withPlugged(plugOwners(plugDays), input.devices);
  // What the user said was on the plugs names the cycles they saw, and teaches
  // the appliances (plug-lessons.ts).
  // What was said plugged in ends with its use on the plug (plug-labels.ts, closePlugged).
  const labels = closeByTraces(await saidOnPlugs(input, wanted), allTraces);
  // A name said on one plug only is that plug's: what it was quiet on is not it.
  const assigned = assignedPlugs(input.devices, labels);
  const named = plugDays.map((day) => ({
    ...day,
    names: nameByPlugLabels(
      day,
      renameByPlugs(day, owners, input.appliances, assigned),
      labels,
      input.appliances,
    ),
  }));
  learnFromPlugs(plugLessons(plugDays, labels, input.appliances, plugUsePeaks(allTraces)));

  const days: RecentDay[] = analyses.map((analysis, index) => {
    const tariff = input.tariffs ? tariffOn(input.tariffs, analysis.day) : null;
    return {
      day: analysis.day,
      minutes: analysis.minutes,
      dayMinutes: lisbonDayLength(analysis.day) / 60,
      totals: nameDay(analysis, input.appliances, tariff, named[index]?.names).totals,
      periodsMap: tariff?.periodsMap ?? null,
    };
  });
  const recent = recentAppliances(days);
  // The days the summary counted, with the names it used.
  const counted = (day: LocalDate) => recent.days.includes(day);
  return {
    recent,
    analyses: analyses.filter((analysis) => counted(analysis.day)),
    tallies: tallyByLabel(named.filter((_, index) => counted(analyses[index]!.day))),
  };
}

/** What was said on the plugs over the days (at most RECENT_DAYS, within the API's 31). */
async function saidOnPlugs(input: RecentInput, days: readonly LocalDate[]): Promise<PlugLabel[]> {
  if (input.plugs.length === 0 || days.length === 0) return [];
  const outcome = await fetchPlugLabels(
    startOfLisbonDay(days.at(-1) as LocalDate),
    startOfLisbonDay(input.today),
  );
  return outcome.ok ? outcome.labels : [];
}

/** Null when a day could not be read. */
export function loadRecentAppliances(input: RecentInput): Promise<RecentAppliances | null> {
  return loadRecentDays(input).then((loaded) => loaded?.recent ?? null);
}

/** The same, with the days' analyses. */
export function loadRecentDays(input: RecentInput): Promise<RecentDays | null> {
  const key = keyOf(input);
  if (latest?.key !== key) {
    const result = load(input);
    latest = { key, result };
    // A failure is not remembered: the next look tries again.
    void result.then((value) => {
      if (value === null && latest?.key === key) latest = null;
    });
  }
  return latest.result;
}
