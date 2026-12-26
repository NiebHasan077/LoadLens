import type { AiProvider } from "../loadlens/ai-notice.ts";
import { ClaudeUnavailableError } from "./ai-errors.ts";

export type { AiProvider };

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

function usableKey(env: Environment, provider: AiProvider) {
  const { setting, placeholder } = PROVIDER_KEYS[provider];
  const apiKey = env[setting]?.trim();
  return apiKey && apiKey !== placeholder ? apiKey : null;
}

/** The selected provider and its key, or an error when that key is missing. */
export function resolveAiProvider(env: Environment): { provider: AiProvider; apiKey: string } {
  const provider = selectedAiProvider(env);
  const apiKey = usableKey(env, provider);
  if (!apiKey) {
    throw new ClaudeUnavailableError(
      `${PROVIDER_KEYS[provider].setting} is not set for the selected AI provider`,
    );
  }
  return { provider, apiKey };
}

/**
 * The provider that may answer when the primary is too busy, or null. Only
 * the AI_FALLBACK_PROVIDER setting turns a fallback on: a key that happens to
 * be present does not. There is no fallback when the setting names the
 * primary again or a provider without a usable key.
 */
export function resolveFallbackProvider(
  env: Environment,
  primary: AiProvider,
): { provider: AiProvider; apiKey: string } | null {
  const name = env.AI_FALLBACK_PROVIDER?.trim().toLowerCase();
  if (!name) return null;
  if (!isAiProvider(name)) {
    throw new ClaudeUnavailableError("AI_FALLBACK_PROVIDER must be claude or openrouter");
  }
  if (name === primary) return null;
  const apiKey = usableKey(env, name);
  return apiKey ? { provider: name, apiKey } : null;
}

/**
 * The providers that can receive what a student sends to the AI: the one that
 * answers, then its fallback. There are none while the settings let no model
 * call go out.
 */
export function aiReceivers(env: Environment): AiProvider[] {
  try {
    const { provider } = resolveAiProvider(env);
    const fallback = resolveFallbackProvider(env, provider);
    return fallback ? [provider, fallback.provider] : [provider];
  } catch (error) {
    if (error instanceof ClaudeUnavailableError) return [];
    throw error;
  }
}
