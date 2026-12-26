import type { PlannerStateScope } from "./persistence.ts";

/** What a student does about an account. Each is the `action` of a form that the page posts to /api/account. */
const ACCOUNT_ACTIONS = [
  "sign-in",
  "sign-out",
  "sign-out-everywhere",
  "delete-account",
  "use-browser-plan",
  "delete-browser-plan",
] as const;

export type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

export function isAccountAction(value: unknown): value is AccountAction {
  return ACCOUNT_ACTIONS.some((action) => action === value);
}

export type AccountState = {
  /** Whether the owner of LoadLens has set Google sign-in up. */
  canSignIn: boolean;
  /**
   * The address of the Google account that this browser is signed in with, or
   * null when it is not signed in. It is empty when Google gave none.
   */
  email: string | null;
  /**
   * The planners whose plan in this browser is not in the account, which has
   * one of its own, and when each last changed (UTC, as SQLite writes it).
   */
  browserPlans: Partial<Record<PlannerStateScope, string>>;
  /** What the student has just asked for and LoadLens could not do. */
  failed: AccountAction | null;
};
