import { configDefaults, defineConfig } from "vitest/config";
import appConfig from "./vite.config.ts";

// Tests that need a running storage service; `just test-native-contract` runs them.
export default defineConfig((env) => {
  const config = appConfig(env);
  return {
    ...config,
    test: {
      ...config.test,
      include: ["src/**/*.service.test.ts"],
      exclude: configDefaults.exclude,
      passWithNoTests: false,
      testTimeout: 60000,
    },
  };
});
