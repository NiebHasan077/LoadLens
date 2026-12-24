import { loadLensDatabase } from "./runtime-env.ts";

// The daily job (worker/index.ts) deletes what no browser has used for a year:
// saved plans, the links to connected Canvas calendars, accounts, and the
// sign-ins to them.

/**
 * How long something may stay unused before the daily job deletes it. The
 * owner chose one year for saved plans (T10), which is also how long the owner
 * cookie lasts after a browser's last visit.
 */
export const UNUSED_RETENTION_DAYS = 365;

/**
 * The most rows of a table that one run of the daily job deletes. Each deleted
 * row costs about two D1 row writes (the row and its primary key's index
 * entry), so a run stays well inside the free allowance of 100,000 a day that
 * saves also need. Any more wait for the next day's run.
 */
export const CLEANUP_BATCH_SIZE = 2000;

/** The tables that the job cleans, and the column that says when a row was last used. */
const LAST_USE = {
  accounts: "used_at",
  canvas_links: "used_at",
  planner_states: "opened_at",
  sign_ins: "used_at",
} as const;

/**
 * Deletes up to CLEANUP_BATCH_SIZE rows that nobody has used for
 * UNUSED_RETENTION_DAYS before `scheduledTime`, and returns how many it
 * deleted. It waits one day more, because the mark of the last use can lag it
 * by up to a day, so it never deletes a row used within the last year.
 */
export async function deleteUnusedRows(table: keyof typeof LAST_USE, scheduledTime: number) {
  const result = await loadLensDatabase()
    .prepare(`
      DELETE FROM ${table} WHERE rowid IN (
        SELECT rowid FROM ${table}
        WHERE ${LAST_USE[table]} < datetime(?, 'unixepoch', ?)
        LIMIT ?
      )
    `)
    .bind(
      Math.floor(scheduledTime / 1000),
      `-${UNUSED_RETENTION_DAYS + 1} days`,
      CLEANUP_BATCH_SIZE,
    )
    .run();
  return result.meta.changes;
}
