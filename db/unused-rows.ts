import { loadLensDatabase } from "./runtime-env.ts";

// The daily job (worker/index.ts) deletes what no browser has used for a year:
// saved plans, the links to connected Canvas calendars, accounts, and the
// sign-ins to them. It also deletes the counts of AI requests of earlier days, as
// the owner chose (W7). Only today's limit anything, and most of them name the
// network address or the browser that they are about.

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

/**
 * It waits one day more, because the mark of the last use can lag it by up to a
 * day, so it never deletes a row used within the last year.
 */
const UNUSED_FOR_A_YEAR = `< datetime(?, 'unixepoch', '-${UNUSED_RETENTION_DAYS + 1} days')`;
/** Days are those of UTC, as in the limits (lib/server/ai-limits.ts). */
const OF_EARLIER_DAYS = "< date(?, 'unixepoch')";

/** The rows that the job deletes from each table, given the time of its run. */
const OLD_ROWS = {
  accounts: `used_at ${UNUSED_FOR_A_YEAR}`,
  ai_address_day: `day ${OF_EARLIER_DAYS}`,
  ai_budget: `day ${OF_EARLIER_DAYS}`,
  ai_rate: `window_start ${OF_EARLIER_DAYS}`,
  ai_usage: `day ${OF_EARLIER_DAYS}`,
  canvas_links: `used_at ${UNUSED_FOR_A_YEAR}`,
  planner_states: `opened_at ${UNUSED_FOR_A_YEAR}`,
  sign_ins: `used_at ${UNUSED_FOR_A_YEAR}`,
};

/** Deletes up to CLEANUP_BATCH_SIZE old rows of a table, and returns how many it deleted. */
export async function deleteUnusedRows(table: keyof typeof OLD_ROWS, scheduledTime: number) {
  const result = await loadLensDatabase()
    .prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${OLD_ROWS[table]} LIMIT ?)`)
    .bind(Math.floor(scheduledTime / 1000), CLEANUP_BATCH_SIZE)
    .run();
  return result.meta.changes;
}
