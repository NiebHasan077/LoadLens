import { loadLensDatabase } from "./runtime-env.ts";

// The links to the Canvas calendars that students have connected, one for each
// owner. They are secrets, so this module gets and gives them only as
// lib/server/canvas-link-key.ts has encrypted them.

export async function readCanvasLink(ownerId: string): Promise<string | null> {
  const row = await loadLensDatabase()
    .prepare("SELECT link FROM canvas_links WHERE owner_id = ?")
    .bind(ownerId)
    .first<{ link: string }>();
  return row?.link ?? null;
}

/** Keeps this link, in place of an earlier one. */
export async function keepCanvasLink(ownerId: string, sealedLink: string): Promise<void> {
  await loadLensDatabase()
    .prepare(`
      INSERT INTO canvas_links (owner_id, link) VALUES (?, ?)
      ON CONFLICT(owner_id) DO UPDATE SET link = excluded.link, used_at = CURRENT_TIMESTAMP
    `)
    .bind(ownerId, sealedLink)
    .run();
}

/**
 * Marks the link used, which keeps it from the daily job (db/unused-rows.ts).
 * The mark moves at most once a day, so most calls write nothing.
 */
export async function markCanvasLinkUsed(ownerId: string): Promise<void> {
  await loadLensDatabase()
    .prepare(`
      UPDATE canvas_links SET used_at = CURRENT_TIMESTAMP
      WHERE owner_id = ? AND used_at < datetime('now', '-1 day')
    `)
    .bind(ownerId)
    .run();
}

export async function deleteCanvasLink(ownerId: string): Promise<void> {
  await loadLensDatabase().prepare("DELETE FROM canvas_links WHERE owner_id = ?").bind(ownerId).run();
}
