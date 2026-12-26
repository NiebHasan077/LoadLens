// What each AI route asks of Claude. This is the one place these values live.

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

// OpenRouter's own defaults, used when it is the primary or the fallback.
export const OPENROUTER_DEFAULT_MODEL = "google/gemini-3.7-flash";
export const OPENROUTER_COACH_DEFAULT_EFFORT = "medium";

export type ClaudeEffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

/** An effort as a setting may spell it. "disabled" asks for no reasoning where a provider allows that. */
export type AiEffortSetting = ClaudeEffortLevel | "disabled";

export type AiRoute = "coach" | "taskDraft" | "syllabus" | "schedule";

type ClaudeRouteSettings = {
  /** How hard Claude should think when nothing else is configured. */
  effort: ClaudeEffortLevel;
  /**
   * Ceiling on output tokens. Thinking counts toward it, so it is sized for
   * thinking plus the answer. It is a limit, not a spend: unused tokens cost
   * nothing.
   */
  maxTokens: number;
  /** Whether ANTHROPIC_EFFORT may replace the effort above. */
  readsEffortSetting: boolean;
};

export const CLAUDE_ROUTE_SETTINGS: Record<AiRoute, ClaudeRouteSettings> = {
  // Interactive, so it favours speed.
  coach: { effort: "low", maxTokens: 4_000, readsEffortSetting: false },
  // A small extraction from one sentence of student text.
  taskDraft: { effort: "low", maxTokens: 2_000, readsEffortSetting: false },
  // Mostly copying, but some days have to be worked out from others. A long
  // syllabus with 60 deadlines takes about 5,000 tokens to answer, and 7,000
  // when each of them names a time zone.
  syllabus: { effort: "medium", maxTokens: 16_000, readsEffortSetting: false },
  // The hardest call: a start for every block of a full week.
  schedule: { effort: "medium", maxTokens: 16_000, readsEffortSetting: true },
};
