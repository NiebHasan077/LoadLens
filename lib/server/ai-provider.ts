import { ClaudeUnavailableError } from "./ai-errors.ts";

export type AiProvider = "claude" | "openrouter";

export const DEFAULT_AI_PROVIDER: AiProvider = "claude";

type Environment = Readonly<Record<string, string | undefined>>;

/** Where each provider's key lives, and the placeholder `.env.example` ships. */
const PROVIDER_KEYS: Record<AiProvider, { setting: string; placeholder: string }> = {
  claude: { setting: "ANTHROPIC_API_KEY", placeholder: "replace_with_your_key" },
  openrouter: {
    setting: "OPENROUTER_API_KEY",
    placeholder: "replace_with_your_openrouter_key",
  },
};

function isAiProvider(name: string): name is AiProvider {
  return Object.hasOwn(PROVIDER_KEYS, name);
}

/**
 * The provider the AI_PROVIDER setting names, or Claude when it is not set.
 * This is the only place a provider is chosen, and it never looks at which
 * keys are present: a key for the other provider changes nothing.
 */
export function selectedAiProvider(env: Environment): AiProvider {
  const name = env.AI_PROVIDER?.trim().toLowerCase();
  if (!name) return DEFAULT_AI_PROVIDER;
  if (isAiProvider(name)) return name;
  throw new ClaudeUnavailableError("AI_PROVIDER must be claude or openrouter");
}

/** The selected provider and its key, or an error when that key is missing. */
export function resolveAiProvider(env: Environment): { provider: AiProvider; apiKey: string } {
  const provider = selectedAiProvider(env);
  const { setting, placeholder } = PROVIDER_KEYS[provider];
  const apiKey = env[setting]?.trim();
  if (!apiKey || apiKey === placeholder) {
    throw new ClaudeUnavailableError(`${setting} is not set for the selected AI provider`);
  }
  return { provider, apiKey };
}
