// The ids of what a student adds in the Weekly Planner.

/**
 * As many new ids as `count` says: the prefix and the time of adding, moved on
 * past any id the week already uses. An id from the number of items would
 * repeat once one is deleted, and two items with one id are edited and deleted
 * together.
 */
function newIds(prefix: string, count: number, takenIds: readonly string[], now: number) {
  const taken = new Set(takenIds);
  const ids: string[] = [];
  for (let stamp = now; ids.length < count; stamp += 1) {
    const id = `${prefix}-${stamp}`;
    if (!taken.has(id)) ids.push(id);
  }
  return ids;
}

export function newManualTaskId(takenIds: readonly string[], now = Date.now()) {
  return newIds("manual", 1, takenIds, now)[0];
}

export function newManualEventIds(count: number, takenIds: readonly string[], now = Date.now()) {
  return newIds("event", count, takenIds, now);
}

/** For events and drafts alike. A draft gives its id to the task it becomes. */
export function newImportedIds(count: number, takenIds: readonly string[], now: number) {
  return newIds("imported", count, takenIds, now);
}
