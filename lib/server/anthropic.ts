import "server-only";

// Compatibility entry point retained for the existing server routes. The
// implementation calls the provider that AI_PROVIDER names, Claude by default.
export * from "./structured-provider.ts";
