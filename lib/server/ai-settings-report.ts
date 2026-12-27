import { loadLensSettings } from "../../db/runtime-env.ts";
import {
  AI_DAILY_REQUESTS_DEFAULT,
  AI_DAILY_REQUESTS_PER_ADDRESS_DEFAULT,
  AI_DAILY_REQUESTS_TOTAL_DEFAULT,
} from "./ai-allowance.ts";
import { AI_LIMIT_SETTINGS, isWholeNumberAboveZero, isZero } from "./ai-limits.ts";
import { aiProviderProblems, type SettingProblem } from "./ai-provider.ts";
import { AI_REQUESTS_PER_MINUTE_DEFAULT } from "./ai-rate-limit.ts";

type Environment = Readonly<Record<string, string | undefined>>;

const LIMITS: Record<(typeof AI_LIMIT_SETTINGS)[number], number> = {
  AI_DAILY_REQUESTS_PER_OWNER: AI_DAILY_REQUESTS_DEFAULT,
  AI_DAILY_REQUESTS_PER_ADDRESS: AI_DAILY_REQUESTS_PER_ADDRESS_DEFAULT,
  AI_DAILY_REQUESTS_TOTAL: AI_DAILY_REQUESTS_TOTAL_DEFAULT,
  AI_REQUESTS_PER_MINUTE_PER_ADDRESS: AI_REQUESTS_PER_MINUTE_DEFAULT,
};

/** Every AI setting that LoadLens cannot use, and what it does instead. */
export function aiSettingProblems(env: Environment): SettingProblem[] {
  const wrongLimits = Object.entries(LIMITS).filter(([setting]) => {
    const value = env[setting]?.trim();
    return value && !isWholeNumberAboveZero(value) && !isZero(value);
  });
  return [
    ...aiProviderProblems(env),
    ...wrongLimits.map(([setting, standard]) => ({
      message: `${setting} is no whole number above 0, so the limit stays ${standard}`,
    })),
  ];
}

let isReported = false;

/**
 * Tells the server's log which AI settings LoadLens cannot use, once for each
 * start of the server. Without it, an owner who mistyped one would only see that
 * the AI does not answer.
 */
export function reportAiSettings() {
  if (isReported) return;
  isReported = true;
  for (const { expected, message } of aiSettingProblems(loadLensSettings())) {
    console.warn(message, ...(expected ? [{ expected }] : []));
  }
}
