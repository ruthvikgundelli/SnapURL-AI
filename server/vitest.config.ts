import { configDefaults, defineConfig } from "vitest/config";

// Unit tests: fast, no database. Integration tests (*.int.test.ts) need
// PostgreSQL and run only through vitest.integration.config.ts.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "**/*.int.test.ts"],
  },
});
