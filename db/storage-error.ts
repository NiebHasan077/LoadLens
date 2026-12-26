// What a failed D1 call tells the server log. The app never creates tables:
// they come from the migrations in drizzle/. A missing table therefore means
// the database never got them, and the log line says how to apply them
// rather than leave a bare SQLite error.

export const APPLY_MIGRATIONS =
  "Apply the migrations in drizzle/: `wrangler d1 migrations apply DB --remote` for the deployed database, `pnpm db:migrate:local` for the dev server's.";

export type StorageFailure = {
  /** The log line: `subject`, plus what to do when a table is missing. */
  message: string;
  details: { errorType: string; reason: string; missingTable?: string };
};

export function storageFailure(subject: string, error: unknown): StorageFailure {
  const reason = error instanceof Error ? error.message : String(error);
  const missingTable = /no such table: (\w+)/.exec(reason)?.[1];
  return {
    message: missingTable
      ? `${subject}: the database has no ${missingTable} table. ${APPLY_MIGRATIONS}`
      : subject,
    details: {
      errorType: error instanceof Error ? error.name : typeof error,
      reason,
      ...(missingTable ? { missingTable } : {}),
    },
  };
}
