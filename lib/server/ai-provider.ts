import type { AiProvider } from "../loadlens/ai-notice.ts";
import { AI_LIMIT_SETTINGS, isZero } from "./ai-limits.ts";
import {
  type AiEffortSetting,
  type AiRoute,
  type AiRouteSettings,
  CLAUDE_ROUTE_SETTINGS,
  DEFAULT_CLAUDE_MODEL,
  OPENROUTER_DEFAULT_MODEL,
  OPENROUTER_ROUTE_SETTINGS,
} from "./ai-route-settings.ts";

// Reads the settings that say who answers the AI requests, and with which model
// and effort. The gateway, the AI Notice and the report in the server's log
// (ai-settings-report.ts) all ask here, so that they cannot disagree.

export type { AiProvider };

type Environment = Readonly<Record<string, string | undefined>>;

/** A provider as one route asks it. */
export type AiProviderChoice = {
  provider: AiProvider;
  apiKey: string;
  model: string;
  effort: AiEffortSetting;
};

/** A setting that LoadLens cannot use, in words for the log. The value stays out of them: it could be a key. */
export type SettingProblem = { message: string; expected?: string };

const DEFAULT_PROVIDER: AiProvider = "claude";

const PROVIDERS: Record<AiProvider, {
  keySetting: string;
  /** What `.env.example` ships in place of the key. */
  placeholder: string;
  defaultModel: string;
  /**
   * The form of its models' names, as strict as they allow: a key that is put
   * there by mistake would go out with every request, and into the log.
   */
  modelName: RegExp;
  routes: Record<AiRoute, AiRouteSettings>;
}> = {
  claude: {
    keySetting: "ANTHROPIC_API_KEY",
    placeholder: "replace_with_your_key",
    defaultModel: DEFAULT_CLAUDE_MODEL,
    modelName: /^claude-[a-z0-9._-]{1,150}$/i,
    routes: CLAUDE_ROUTE_SETTINGS,
  },
  openrouter: {
    keySetting: "OPENROUTER_API_KEY",
    placeholder: "replace_with_your_openrouter_key",
    defaultModel: OPENROUTER_DEFAULT_MODEL,
    modelName: /^(?=.{1,160}$)~?[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*(?::[a-z0-9._-]+)?$/i,
    routes: OPENROUTER_ROUTE_SETTINGS,
  },
};

const ROUTES = Object.keys(CLAUDE_ROUTE_SETTINGS) as AiRoute[];
const PROVIDER_NAMES = Object.keys(PROVIDERS).join(" or ");
const EFFORTS: readonly string[] = ["disabled", "low", "medium", "high", "xhigh", "max"] satisfies AiEffortSetting[];
/** What a key is made of. One that was pasted with curly quotes around it would fail every request. */
const KEY = /^[\x21-\x7e]+$/;

const AI_IS_OFF = "the AI features are off";
const NO_FALLBACK = "there is no fallback";

/** The settings as they are read, one after another. */
type Settings = {
  valueOf: (setting: string) => string;
  /** Notes a setting that is of no use, with the reason and what follows from it. Returns null in its place. */
  cannotUse: (setting: string, reason: string, effect: string, expected?: string) => null;
};

type KeyedProvider = { provider: AiProvider; apiKey: string };

function isEffort(value: string): value is AiEffortSetting {
  return EFFORTS.includes(value);
}

function providerNamed(name: string): AiProvider | null {
  const known = name.toLowerCase();
  return Object.hasOwn(PROVIDERS, known) ? known as AiProvider : null;
}

function withKey(settings: Settings, provider: AiProvider, effect: string): KeyedProvider | null {
  const { keySetting, placeholder } = PROVIDERS[provider];
  const apiKey = settings.valueOf(keySetting);
  if (!apiKey || apiKey === placeholder) return settings.cannotUse(keySetting, "is not set", effect);
  return KEY.test(apiKey) ? { provider, apiKey } : settings.cannotUse(keySetting, "is no key", effect);
}

/**
 * The provider that is asked first: the one that AI_PROVIDER names, or Claude.
 * Which keys are there decides nothing, so a key for the other provider never
 * takes the place of a missing one.
 */
function primaryOf(settings: Settings): KeyedProvider | null {
  const provider = providerNamed(settings.valueOf("AI_PROVIDER") || DEFAULT_PROVIDER);
  return provider
    ? withKey(settings, provider, AI_IS_OFF)
    : settings.cannotUse("AI_PROVIDER", "names no provider", AI_IS_OFF, PROVIDER_NAMES);
}

/**
 * The provider that answers when the first one is too busy. Only
 * AI_FALLBACK_PROVIDER turns it on, because with it a student's text can reach a
 * second provider.
 */
function fallbackOf(settings: Settings, first: AiProvider): KeyedProvider | null {
  const setting = "AI_FALLBACK_PROVIDER";
  const name = settings.valueOf(setting);
  if (!name) return null;
  const provider = providerNamed(name);
  if (!provider) return settings.cannotUse(setting, "names no provider", NO_FALLBACK, PROVIDER_NAMES);
  if (provider === first) return settings.cannotUse(setting, "names the provider that is asked first", NO_FALLBACK);
  return withKey(settings, provider, NO_FALLBACK);
}

/** How a route asks this provider, or null when the name of its model cannot be one. */
function choiceFor(
  route: AiRoute,
  settings: Settings,
  { apiKey, provider }: KeyedProvider,
  without: string,
): AiProviderChoice | null {
  const { defaultModel, modelName, routes } = PROVIDERS[provider];
  const { effort, effortSetting, modelSetting } = routes[route];
  const level = effortSetting ? settings.valueOf(effortSetting).toLowerCase() : "";
  if (effortSetting && level && !isEffort(level)) {
    settings.cannotUse(effortSetting, "is no effort", `${effort} is used`, "low, medium, high, xhigh or max");
  }
  const model = settings.valueOf(modelSetting) || defaultModel;
  if (!modelName.test(model)) {
    // The default model does not step in: it could cost many times what the owner meant to pay.
    const features = route === "coach" ? "the Coach" : "every AI feature but the Coach";
    return settings.cannotUse(modelSetting, "is no model name", `${features} ${without}`, `a name such as ${defaultModel}`);
  }
  return { provider, apiKey, model, effort: isEffort(level) ? level : effort };
}

function readAiSettings(env: Environment) {
  // By setting, because three routes share one model, and each finds it wrong.
  const problems = new Map<string, SettingProblem>();
  const settings: Settings = {
    valueOf: (setting) => env[setting]?.trim() ?? "",
    cannotUse(setting, reason, effect, expected) {
      problems.set(setting, { message: `${setting} ${reason}, so ${effect}`, ...(expected && { expected }) });
      return null;
    },
  };
  // No request allowed is the same as no AI. Otherwise a student would first be asked
  // to agree to the AI, and then be refused.
  const noRequests = AI_LIMIT_SETTINGS.find((setting) => isZero(settings.valueOf(setting)));
  const primary = noRequests ? settings.cannotUse(noRequests, "is 0", AI_IS_OFF) : primaryOf(settings);
  const fallback = primary && fallbackOf(settings, primary.provider);
  const answering = new Map(ROUTES.map((route) => {
    const first = primary && choiceFor(route, settings, primary, "is off");
    const second = fallback && choiceFor(route, settings, fallback, "has no fallback");
    // The fallback stands in for a busy provider, never for one with a wrong setting.
    return [route, first ? [first, second].filter((choice) => choice !== null) : []];
  }));
  return { answering, problems: [...problems.values()] };
}

/** Who answers a route: the provider that is asked first, then its fallback. Nobody when the route has no AI. */
export function aiProvidersFor(route: AiRoute, env: Environment): AiProviderChoice[] {
  return readAiSettings(env).answering.get(route) ?? [];
}

/**
 * The providers that can receive what a student sends to the AI, first the one
 * that answers and then its fallback. There are none while the settings let no
 * model call go out.
 */
export function aiReceivers(env: Environment): AiProvider[] {
  const choices = [...readAiSettings(env).answering.values()].flat();
  return [...new Set(choices.map(({ provider }) => provider))];
}

/** What is wrong with the settings that choose a provider, its model and its effort. */
export function aiProviderProblems(env: Environment): SettingProblem[] {
  return readAiSettings(env).problems;
}
