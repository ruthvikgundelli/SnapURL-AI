import { z } from "zod";

// Environment variables are validated once, at startup, so a misconfigured
// server fails immediately with a clear message instead of failing later.
//
// Error messages name the variable and the rule it broke, but never include
// the value: DATABASE_URL contains the database password.

// An empty variable (e.g. `PORT=`) is treated the same as an unset one.
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const PORT_RULE = "must be an integer between 1 and 65535";

function isPostgresUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "postgresql:" || protocol === "postgres:";
}

// The variables the Prisma CLI and the database test setup need. Nothing else
// may be required here: these files are read by `prisma generate` (on install),
// the migrate commands and the integration test setup.
const databaseEnvSchema = z.object({
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z
      .enum(["development", "test", "production"], {
        error: "must be one of: development, test, production",
      })
      .default("development"),
  ),
  DATABASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .string({ error: "is required (see server/.env.example)" })
      .refine(isPostgresUrl, { error: "must be a postgresql:// or postgres:// URL" }),
  ),
});

// Everything the running server needs: the database variables plus app-only ones.
const envSchema = databaseEnvSchema.extend({
  PORT: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ error: PORT_RULE })
      .int({ error: PORT_RULE })
      .min(1, { error: PORT_RULE })
      .max(65535, { error: PORT_RULE })
      .default(5050),
  ),
});

export type DatabaseEnv = z.infer<typeof databaseEnvSchema>;
export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  // One "<VARIABLE>: <problem>" line per invalid variable, never the value.
  readonly issues: string[];

  constructor(issues: string[]) {
    super(["Invalid environment configuration:", ...issues.map((issue) => `  - ${issue}`)].join("\n"));
    this.name = "EnvValidationError";
    this.issues = issues;
  }
}

// Validates and converts environment variables for the running server
// (e.g. process.env). Throws EnvValidationError listing every invalid variable at once.
export function parseEnv(source: NodeJS.ProcessEnv): Env {
  return parseWith(envSchema, source);
}

// Validates only NODE_ENV and DATABASE_URL, ignoring every other variable.
// Used by the Prisma CLI and the test setup, which must keep working when
// app-only variables are missing or invalid.
export function parseDatabaseEnv(source: NodeJS.ProcessEnv): DatabaseEnv {
  return parseWith(databaseEnvSchema, source);
}

function parseWith<T>(schema: z.ZodType<T>, source: NodeJS.ProcessEnv): T {
  const result = schema.safeParse(source);
  if (result.success) return result.data;

  // Keep only the first problem per variable so each appears once.
  const issues: string[] = [];
  const reported = new Set<string>();
  for (const issue of result.error.issues) {
    const name = issue.path.join(".");
    if (reported.has(name)) continue;
    reported.add(name);
    issues.push(`${name}: ${issue.message}`);
  }
  throw new EnvValidationError(issues);
}
