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

const envSchema = z.object({
  NODE_ENV: z.preprocess(
    emptyToUndefined,
    z
      .enum(["development", "test", "production"], {
        error: "must be one of: development, test, production",
      })
      .default("development"),
  ),
  PORT: z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ error: PORT_RULE })
      .int({ error: PORT_RULE })
      .min(1, { error: PORT_RULE })
      .max(65535, { error: PORT_RULE })
      .default(5050),
  ),
  DATABASE_URL: z.preprocess(
    emptyToUndefined,
    z
      .string({ error: "is required (see server/.env.example)" })
      .refine(isPostgresUrl, { error: "must be a postgresql:// or postgres:// URL" }),
  ),
});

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

// Validates and converts environment variables (e.g. process.env).
// Throws EnvValidationError listing every invalid variable at once.
export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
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
