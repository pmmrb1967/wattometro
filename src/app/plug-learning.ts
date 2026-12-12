// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Gives the plugs' lessons (src/nilm/plug-lessons.ts) to the appliances, as
 * naming a cycle by hand does (addAppliance: a new appliance, or wider
 * durations for one of that name and shape). Each lesson once per page life,
 * one at a time: each changes the appliances, and the pages work the names out
 * again with them.
 */
import { labelKey } from '../nilm/plug-check';
import type { PlugLesson } from '../nilm/plug-lessons';
import { addAppliance } from './appliances-store';

const given = new Set<string>();
let queue: Promise<void> = Promise.resolve();

export function learnFromPlugs(lessons: readonly PlugLesson[]): void {
  for (const lesson of lessons) {
    const key = `${labelKey(lesson.label)}|${lesson.at}`;
    if (given.has(key)) continue;
    given.add(key);
    queue = queue.then(async () => {
      await addAppliance(lesson.label, lesson.descriptor);
    });
  }
}
