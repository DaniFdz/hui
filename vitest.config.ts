// Vitest settings behind `npm test`. Kept apart from vite.config.ts so tests run without the dev gateway plugin.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["{bin,cli,desktop,evals,mobile,scripts,server,src}/**/*.test.{ts,mjs,js}"],
    // A test or hook that never ends fails after five minutes, far past the slowest one, and the log names it.
    testTimeout: 300_000,
    hookTimeout: 300_000,
    restoreMocks: true,
    unstubGlobals: true,
    setupFiles: ["./vitest.setup.ts"],
    // Half the runner's cores on CI: a 4 vCPU hosted runner runs two workers instead of three, which leaves more room
    // for the headless browsers the browser suite launches than Vitest's default does. That is a judgement, not a
    // measured win: at 4 cores the cap costs wall time (~22% in #626) and was not shown to prevent the stall it
    // targets. A local `vitest run` keeps Vitest's default of one worker per core minus one.
    maxWorkers: process.env.CI ? "50%" : undefined,
  },
});
