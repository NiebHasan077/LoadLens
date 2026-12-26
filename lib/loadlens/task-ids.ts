/**
 * The id of a task the student adds in the Weekly Planner: `manual-` and the
 * time it was added, moved on past any id the week already uses. An id from
 * the number of tasks would repeat once a task is deleted, and two tasks
 * with one id are edited and deleted together.
 */
export function newManualTaskId(takenIds: readonly string[], now = Date.now()) {
  const taken = new Set(takenIds);
  let stamp = now;
  while (taken.has(`manual-${stamp}`)) stamp += 1;
  return `manual-${stamp}`;
}
