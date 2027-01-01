import { configDefaults, defineConfig } from "vitest/config";
import { loadTestEnv } from "./test/test-env.js";

// Integration tests run against the real snapurl_test database only.
// loadTestEnv() runs when this config loads: if .env.test is missing, unsafe or
// names any other database, the run stops before a single test or connection.
// A shell DATABASE_URL is never read; `test.env` overrides it in every worker.
const { DATABASE_URL } = loadTestEnv();

export default defineConfig({
  test: {
    include: ["**/*.int.test.ts"],
    exclude: [...configDefaults.exclude],
    env: { NODE_ENV: "test", DATABASE_URL },
    // One file at a time, so one file's TRUNCATE never races another's tests.
    fileParallelism: false,
    globalSetup: ["./test/global-setup.ts"],
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
