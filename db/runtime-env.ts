type LoadLensRuntimeEnv = {
  DB?: D1Database;
};

declare global {
  var __loadlensRuntimeEnv: LoadLensRuntimeEnv | undefined;
}

export function setLoadLensRuntimeEnv(env: LoadLensRuntimeEnv) {
  globalThis.__loadlensRuntimeEnv = env;
}

export function getLoadLensRuntimeEnv() {
  return globalThis.__loadlensRuntimeEnv;
}
