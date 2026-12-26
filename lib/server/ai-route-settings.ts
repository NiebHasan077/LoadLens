// What each AI route asks of each provider. This is the one place these values live.

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";
export const OPENROUTER_DEFAULT_MODEL = "google/gemini-3.7-flash";

export type ClaudeEffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

/** An effort as a setting may spell it. "disabled" asks for no reasoning where a provider allows that. */
export type AiEffortSetting = ClaudeEffortLevel | "disabled";

export type AiRoute = "coach" | "taskDraft" | "syllabus" | "schedule";

export type AiRouteSettings = {
  /** The setting that names the model. */
  modelSetting: string;
  /** How hard the model should think when nothing else is configured. */
  effort: ClaudeEffortLevel;
  /** The setting that may replace the effort above, where there is one. */
  effortSetting: string | null;
};

type ClaudeRouteSettings = AiRouteSettings & {
  /**
   * Ceiling on output tokens. Thinking counts toward it, so it is sized for
   * thinking plus the answer. It is a limit, not a spend: unused tokens cost
   * nothing.
   */
  maxTokens: number;
};

export const CLAUDE_ROUTE_SETTINGS: Record<AiRoute, ClaudeRouteSettings> = {
  // Interactive, so it favours speed.
  coach: {
    modelSetting: "ANTHROPIC_COACH_MODEL",
    effort: "low",
    effortSetting: "ANTHROPIC_COACH_EFFORT",
    maxTokens: 4_000,
  },
  // A small extraction from one sentence of student text.
  taskDraft: { modelSetting: "ANTHROPIC_MODEL", effort: "low", effortSetting: null, maxTokens: 2_000 },
  // Mostly copying, but some days have to be worked out from others. A long
  // syllabus with 60 deadlines takes about 5,000 tokens to answer, and 7,000
  // when each of them names a time zone.
  syllabus: { modelSetting: "ANTHROPIC_MODEL", effort: "medium", effortSetting: null, maxTokens: 16_000 },
  // The hardest call: a start for every block of a full week.
  schedule: {
    modelSetting: "ANTHROPIC_MODEL",
    effort: "medium",
    effortSetting: "ANTHROPIC_EFFORT",
    maxTokens: 16_000,
  },
};

const OPENROUTER_PLANNER: AiRouteSettings = {
  modelSetting: "OPENROUTER_MODEL",
  effort: "low",
  effortSetting: "OPENROUTER_EFFORT",
};

/** On OpenRouter the routes pass their own limit on output tokens. */
export const OPENROUTER_ROUTE_SETTINGS: Record<AiRoute, AiRouteSettings> = {
  coach: {
    modelSetting: "OPENROUTER_COACH_MODEL",
    effort: "medium",
    effortSetting: "OPENROUTER_COACH_EFFORT",
  },
  taskDraft: OPENROUTER_PLANNER,
  syllabus: OPENROUTER_PLANNER,
  schedule: OPENROUTER_PLANNER,
};
