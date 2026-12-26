import { loadLensDatabase } from "./runtime-env.ts";
import { storageFailure } from "./storage-error.ts";

// The accounts of students who sign in with Google, and the browsers that are
// signed in to them (db/schema.ts). An account is known by the id of the
// Google account, and holds no name and no email address.

export type Account = {
  googleId: string;
  /** What the account's plans and Canvas link are saved under. */
  ownerId: string;
};

/** The account of a Google account, which the first sign-in with it makes. */
export async function accountFor(googleId: string): Promise<Account> {
  const row = await loadLensDatabase()
    .prepare(`
      INSERT INTO accounts (google_id, owner_id) VALUES (?, ?)
      ON CONFLICT(google_id) DO UPDATE SET used_at = CURRENT_TIMESTAMP
      RETURNING owner_id
    `)
    // The colon keeps it apart from the ids in browsers' owner cookies (lib/server/owner.ts).
    .bind(googleId, `account:${crypto.randomUUID()}`)
    .first<{ owner_id: string }>();
  if (!row) throw new Error("The account was not stored.");
  return { googleId, ownerId: row.owner_id };
}

export async function keepSignIn(tokenHash: string, { googleId }: Account): Promise<void> {
  await loadLensDatabase()
    .prepare("INSERT INTO sign_ins (token_hash, google_id) VALUES (?, ?)")
    .bind(tokenHash, googleId)
    .run();
}

/**
 * The account behind a sign-in, or null when that has ended. It marks both
 * used, which keeps them from the daily job (db/unused-rows.ts). The marks move
 * at most once a day, so most calls write nothing. A failed mark is logged and
 * the student stays signed in.
 */
export async function signedInAccount(tokenHash: string): Promise<Account | null> {
  const d1 = loadLensDatabase();
  const row = await d1
    .prepare(`
      SELECT google_id, owner_id, sign_ins.used_at < datetime('now', '-1 day') AS mark_due
      FROM sign_ins JOIN accounts USING (google_id) WHERE token_hash = ?
    `)
    .bind(tokenHash)
    .first<{ google_id: string; mark_due: number; owner_id: string }>();
  if (!row) return null;
  if (row.mark_due) {
    try {
      await d1.batch([
        d1.prepare("UPDATE accounts SET used_at = CURRENT_TIMESTAMP WHERE google_id = ?").bind(row.google_id),
        d1.prepare("UPDATE sign_ins SET used_at = CURRENT_TIMESTAMP WHERE token_hash = ?").bind(tokenHash),
      ]);
    } catch (error) {
      const failure = storageFailure("Marking an account used failed", error);
      console.warn(failure.message, failure.details);
    }
  }
  return { googleId: row.google_id, ownerId: row.owner_id };
}

/** Signs one browser out. */
export async function endSignIn(tokenHash: string): Promise<void> {
  await loadLensDatabase().prepare("DELETE FROM sign_ins WHERE token_hash = ?").bind(tokenHash).run();
}

/** Signs every browser of an account out. */
export async function endAllSignIns({ googleId }: Account): Promise<void> {
  await loadLensDatabase().prepare("DELETE FROM sign_ins WHERE google_id = ?").bind(googleId).run();
}

/** Deletes an account with all that is saved in it, or nothing at all when that fails. */
export async function deleteAccount({ googleId, ownerId }: Account): Promise<void> {
  const d1 = loadLensDatabase();
  await d1.batch([
    d1.prepare("DELETE FROM planner_states WHERE owner_id = ?").bind(ownerId),
    d1.prepare("DELETE FROM canvas_links WHERE owner_id = ?").bind(ownerId),
    d1.prepare("DELETE FROM sign_ins WHERE google_id = ?").bind(googleId),
    d1.prepare("DELETE FROM accounts WHERE google_id = ?").bind(googleId),
  ]);
}
