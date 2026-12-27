import { sql } from "drizzle-orm";
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One saved plan per owner and planner: owner_id is the id in a browser's owner
// cookie or that of an account (lib/server/owner.ts), and scope is "weekly" or
// "courses". opened_at is when a browser last opened or saved it; the daily job
// deletes a plan nobody opens for a year (db/unused-rows.ts). opened_at has no
// index on purpose: the job reads the whole table once a day, while an index
// would add a D1 row write to every save. saved_by and save_number say which
// page of the app sent the plan and which of that page's saves it was, so that
// a page left open cannot save over newer work. Plans from before P16 have the
// defaults.
export const plannerStates = sqliteTable(
  "planner_states",
  {
    ownerId: text("owner_id").notNull(),
    scope: text("scope").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    payload: text("payload").notNull(),
    updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    openedAt: text("opened_at").notNull().default(sql`CURRENT_TIMESTAMP`),
    savedBy: text("saved_by").notNull().default(""),
    saveNumber: integer("save_number").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.ownerId, table.scope] })],
);

// The link to the Canvas calendar that an owner has connected. Whoever has the
// link can read that calendar, so it is kept only encrypted, with a key that is
// not in the database (lib/server/canvas-link-key.ts). used_at is when LoadLens
// last read the calendar with it; the daily job deletes a link nobody uses for
// a year (db/unused-rows.ts).
export const canvasLinks = sqliteTable("canvas_links", {
  ownerId: text("owner_id").primaryKey().notNull(),
  link: text("link").notNull(),
  usedAt: text("used_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

// The students who have signed in with Google, by the id of their Google
// account. owner_id is what their plans and Canvas link are saved under. It is
// made at random and never leaves the server. used_at is when a browser last
// used the account; the daily job deletes one nobody uses for a year, as it
// does with what is saved in it (db/unused-rows.ts).
export const accounts = sqliteTable("accounts", {
  googleId: text("google_id").primaryKey().notNull(),
  ownerId: text("owner_id").notNull(),
  usedAt: text("used_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

// The browsers that are signed in. Each holds a random token in a cookie
// (lib/server/sign-in.ts), of which only the hash is kept here, so a copy of
// the database signs nobody in.
export const signIns = sqliteTable("sign_ins", {
  tokenHash: text("token_hash").primaryKey().notNull(),
  googleId: text("google_id").notNull(),
  usedAt: text("used_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

// AI requests per owner and UTC day (YYYY-MM-DD), for the daily allowance in
// lib/server/ai-allowance.ts. The daily job deletes the counts of earlier days
// here and in the three tables below (db/unused-rows.ts).
export const aiUsage = sqliteTable(
  "ai_usage",
  {
    ownerId: text("owner_id").notNull(),
    day: text("day").notNull(),
    requests: integer("requests").notNull(),
  },
  (table) => [primaryKey({ columns: [table.ownerId, table.day] })],
);

// AI requests by the whole app per UTC day (YYYY-MM-DD), for the daily budget
// in lib/server/ai-allowance.ts.
export const aiBudget = sqliteTable("ai_budget", {
  day: text("day").primaryKey().notNull(),
  requests: integer("requests").notNull(),
});

// Requests per client address in the current UTC minute (YYYY-MM-DDTHH:MM), for
// the rate limits in lib/server/ai-rate-limit.ts. One row per address for the AI
// routes, and one named "calendar" and the address for Canvas calendars.
export const aiRate = sqliteTable("ai_rate", {
  address: text("address").primaryKey().notNull(),
  windowStart: text("window_start").notNull(),
  requests: integer("requests").notNull(),
});

// AI requests per client address in the current UTC day (YYYY-MM-DD), for the
// daily cap per address in lib/server/ai-allowance.ts. One row per address,
// reused each day.
export const aiAddressDay = sqliteTable("ai_address_day", {
  address: text("address").primaryKey().notNull(),
  day: text("day").notNull(),
  requests: integer("requests").notNull(),
});
