import { z } from "zod";

// Environment variables are validated once, at startup, so a misconfigured
// server fails immediately with a clear message instead of failing later.
//
// Error messages name the variable and the rule it broke, but never include
// the value: DATABASE_URL contains the database password.

// An empty variable (e.g. `PORT=`) is treated the same as an unset one.
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const PORT_RULE = "must be an integer between 1 and 65535";
const JWT_SECRET_MIN_LENGTH = 43; // 256 bits as base64url (D5)
const DEFAULT_APP_ORIGIN = "http://localhost:5173"; // the Vite dev server (D9)
const DEFAULT_PUBLIC_BASE_URL = "http://localhost:5050"; // this server in development (Milestone 3, D2)
const POSITIVE_INTEGER_RULE = "must be a positive whole number";
const BARE_ORIGIN_RULE = "must be a bare http(s) origin such as https://example.com (no path, query or credentials)";

function isPostgresUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "postgresql:" || protocol === "postgres:";
}

function isPlaceholderSecret(value: string): boolean {
  return value.includes("CHANGE_ME") || value === "your-secret-key-here";
}

// A bare http(s) origin: scheme, host and optional port only. A lone trailing
// "/" is allowed because URL always reports at least "/" as the path.
function isBareHttpOrigin(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === ""
  );
}

// An optional bare http(s) origin, stored normalised, e.g. "https://example.com".
function bareHttpOrigin() {
  return z.preprocess(
    emptyToUndefined,
    z
      .string()
      .refine(isBareHttpOrigin, { error: BARE_ORIGIN_RULE })
      .transform((value) => new URL(value).origin)
      .optional(),
  );
}

// A positive whole number with a default; an empty value counts as unset.
function positiveInteger(defaultValue: number) {
  return z.preprocess(
    emptyToUndefined,
    z.coerce
      .number({ error: POSITIVE_INTEGER_RULE })
      .int({ error: POSITIVE_INTEGER_RULE })
      .min(1, { error: POSITIVE_INTEGER_RULE })
      .default(defaultValue),
  );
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
const envSchema = databaseEnvSchema
  .extend({
    PORT: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number({ error: PORT_RULE })
        .int({ error: PORT_RULE })
        .min(1, { error: PORT_RULE })
        .max(65535, { error: PORT_RULE })
        .default(5050),
    ),
    // Signs session tokens. Custom messages only, so the value is never echoed.
    JWT_SECRET: z.preprocess(
      emptyToUndefined,
      z
        .string({ error: "is required (see server/.env.example)" })
        .min(JWT_SECRET_MIN_LENGTH, {
          error: `must be at least ${JWT_SECRET_MIN_LENGTH} characters (see server/.env.example)`,
        })
        .refine((value) => !isPlaceholderSecret(value), { error: "must not be a placeholder value" }),
    ),
    // The browser origin allowed to call the API, stored as e.g. "https://example.com".
    APP_ORIGIN: bareHttpOrigin(),
    // The public origin short links are served from, e.g. "https://snap.example".
    PUBLIC_BASE_URL: bareHttpOrigin(),
    // Link creations allowed per user per minute (Milestone 3, M7).
    LINK_CREATE_LIMIT_PER_MINUTE: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number({ error: POSITIVE_INTEGER_RULE })
        .int({ error: POSITIVE_INTEGER_RULE })
        .min(1, { error: POSITIVE_INTEGER_RULE })
        .default(30),
    ),
    // Click buffer (Milestone 3, M5, D3).
    CLICK_BUFFER_MAX: positiveInteger(20_000),
    CLICK_FLUSH_INTERVAL_MS: positiveInteger(1_000),
    CLICK_FLUSH_MAX_BATCH: positiveInteger(500),
    CLICK_FLUSH_MAX_ATTEMPTS: positiveInteger(3),
    // Graceful shutdown (Milestone 3, M6): one deadline for requests, the click drain and the disconnect.
    SHUTDOWN_TIMEOUT_MS: positiveInteger(10_000),
    // Google Gemini (Milestone 5, C4). Optional: without a key, AI analysis is off.
    // The key is sent as an HTTP header, so only visible ASCII characters are allowed.
    GEMINI_API_KEY: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^[!-~]+$/, { error: "must contain only visible ASCII characters, without spaces" })
        .refine((value) => !isPlaceholderSecret(value), { error: "must not be a placeholder value" })
        .optional(),
    ),
    GEMINI_MODEL: z.preprocess(emptyToUndefined, z.string().default("gemini-3.5-flash-lite")),
    // Gemini requests per UTC day for the whole app, retries included. It limits calls, not money.
    AI_DAILY_LIMIT_TOTAL: positiveInteger(200),
    // Accepted analysis requests per user per UTC day. Automatic retries are free to the user.
    AI_DAILY_LIMIT_PER_USER: positiveInteger(10),
  })
  // Both origins depend on NODE_ENV: required in production, a local default elsewhere.
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== "production") return;
    for (const name of ["APP_ORIGIN", "PUBLIC_BASE_URL"] as const) {
      if (env[name] === undefined) {
        ctx.addIssue({ code: "custom", path: [name], message: "is required when NODE_ENV=production" });
      }
    }
  })
  .transform((env) => ({
    ...env,
    APP_ORIGIN: env.APP_ORIGIN ?? DEFAULT_APP_ORIGIN,
    PUBLIC_BASE_URL: env.PUBLIC_BASE_URL ?? DEFAULT_PUBLIC_BASE_URL,
  }));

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
