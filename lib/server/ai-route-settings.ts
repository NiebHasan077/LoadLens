// What each AI route asks of Claude. This is the one place these values live.

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

export type ClaudeEffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

export type AiRoute = "coach" | "taskDraft" | "schedule" | "explanation";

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
  // The hardest call: a full week of placements plus the explanation.
  schedule: { effort: "medium", maxTokens: 16_000, readsEffortSetting: true },
  // Legacy route that the UI no longer calls.
  explanation: { effort: "low", maxTokens: 2_000, readsEffortSetting: false },
};
