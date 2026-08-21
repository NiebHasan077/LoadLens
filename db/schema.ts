import { sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const plannerStates = sqliteTable("planner_states", {
  scope: text("scope").primaryKey(),
  schemaVersion: integer("schema_version").notNull(),
  payload: text("payload").notNull(),
  updatedAt: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});
