// The AI Notice: what a student reads before LoadLens first sends their data to
// an AI model. A request names the notice that the student agreed to.

export type AiProvider = "claude" | "openrouter";

/**
 * Raise it when the text below comes to name something else, and every student
 * is asked again. `tests/rendered-ai-routes.test.mts` holds what each route sends.
 */
const VERSION = 4;

export const AI_NOTICE_INTRODUCTION = "LoadLens plans your week without AI. Four features send your time zone and some of your data to an AI model, and only when you use them.";

export const AI_FEATURES = [
  {
    name: "Plan with AI",
    sends: "the names, dates, lengths, and importance of your tasks, your free time, your work rhythm, and the wishes you write for your plan. It does not send the names of your classes and events.",
  },
  {
    name: "LoadLens Coach",
    sends: "what you write to it, and everything in the week or course draft on your screen: your classes, events, and tasks, with their times and places. It also sends the names and dates of your deadlines after that week.",
  },
  {
    name: "Task in your own words",
    sends: "what you write, and the dates of the week.",
  },
  {
    name: "Read a syllabus",
    sends: "the text of the syllabus that you paste or take from a file, and today’s date.",
  },
] as const;

const PROVIDERS: Record<AiProvider, { name: string; terms: string }> = {
  claude: {
    name: "Anthropic, the company behind the AI model Claude",
    terms: "Anthropic deletes it within 30 days, or later if it suspects misuse or the law requires it, and does not train its models with it.",
  },
  openrouter: {
    name: "OpenRouter, which passes it on to a company that runs an AI model",
    terms: "LoadLens allows only companies that do not collect it.",
  },
};

/** Who gets the data, the provider that answers first and then its fallback, and what they do with it. */
export function whoReceives(receivers: readonly AiProvider[]): string[] {
  return receivers.map((receiver, index) => {
    const { name, terms } = PROVIDERS[receiver];
    return `${index === 0 ? `Your data goes to ${name}` : `When that service is too busy, it goes to ${name}`}. ${terms}`;
  });
}

/** The request header that names the notice the student agreed to. */
export const AI_CONSENT_HEADER = "x-loadlens-ai-notice";

/** Names the notice for these receivers, or null when nobody receives anything. */
export function aiNoticeId(receivers: readonly AiProvider[]): string | null {
  return receivers.length > 0 ? [VERSION, ...receivers].join("-") : null;
}
