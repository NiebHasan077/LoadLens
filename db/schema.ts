import { sql } from "drizzle-orm";
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const plannerStates = sqliteTable("planner_states", {
  scope: text("scope").primaryKey(),
  schemaVersion: integer("schema_version").notNull(),
  payload: text("payload").notNull(),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

// AI requests per owner and UTC day (YYYY-MM-DD), for the daily allowance in
// lib/server/ai-allowance.ts.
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

// AI requests per client address in the current UTC minute (YYYY-MM-DDTHH:MM),
// for the rate limit in lib/server/ai-rate-limit.ts. One row per address.
export const aiRate = sqliteTable("ai_rate", {
  address: text("address").primaryKey().notNull(),
  windowStart: text("window_start").notNull(),
  requests: integer("requests").notNull(),
});

// AI requests per client address in the current UTC day (YYYY-MM-DD), for the
// daily cap per address in lib/server/ai-allowance.ts. One row per address,
// reused each day, so it keeps only each address's latest day, not a history.
export const aiAddressDay = sqliteTable("ai_address_day", {
  address: text("address").primaryKey().notNull(),
  day: text("day").notNull(),
  requests: integer("requests").notNull(),
});
