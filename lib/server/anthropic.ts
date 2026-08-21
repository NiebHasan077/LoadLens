import "server-only";

// Compatibility entry point retained for the existing server routes. The
// implementation is provider-neutral and prefers OpenRouter when configured.
export * from "./structured-provider.ts";
