import "server-only";

// The entry point the server routes import. The "server-only" guard above
// fails the build if a client component ever pulls the AI gateway, and with
// it the provider keys, into the browser bundle. The gateway itself lives in
// structured-provider.ts, which the tests import directly.
export * from "./structured-provider.ts";
