// Error names that may appear in logs. `error.name` is an ordinary, writable
// property, so any value outside this list is replaced by a fixed label: a name
// could otherwise carry a secret, newlines (forged log lines) or huge text.
const LOGGABLE_ERROR_NAMES: ReadonlySet<string> = new Set([
  // Built-in JavaScript errors.
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
  // Prisma 7 client errors and the pg driver adapter's error.
  "PrismaClientKnownRequestError",
  "PrismaClientUnknownRequestError",
  "PrismaClientRustPanicError",
  "PrismaClientInitializationError",
  "PrismaClientValidationError",
  "DriverAdapterError",
]);

const UNLISTED_ERROR_NAME = "UnlistedError";

// A short, safe label for logs: an allowlisted error name, plus the error's code
// when that code is a plain identifier (e.g. "PrismaClientKnownRequestError: P2002").
// A raw-query error also gets its cause ("...: P2010, LengthMismatch 22001").
//
// Neither the message nor an arbitrary name is ever used. Driver messages can
// contain the connection URL (and so the password), Prisma errors can embed the
// failing row (e.g. a password hash), and a name can be set to anything.
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const name: unknown = error.name;
  const label =
    typeof name === "string" && LOGGABLE_ERROR_NAMES.has(name) ? name : UNLISTED_ERROR_NAME;
  const code: unknown = (error as { code?: unknown }).code;
  if (!isPlainCode(code)) return label;
  const cause = code === "P2010" ? rawQueryCause(error) : "";
  return cause === "" ? `${label}: ${code}` : `${label}: ${code}, ${cause}`;
}

const isPlainCode = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_]{1,32}$/.test(value);

// Prisma reports every failed raw query as P2010; the driver adapter's cause says why:
// its kind (e.g. "DatabaseNotReachable") and, if PostgreSQL answered, the SQLSTATE.
// The cause's other fields (messages, host, user) are never used.
function rawQueryCause(error: Error): string {
  const { meta } = error as { meta?: { driverAdapterError?: { cause?: { kind?: unknown; originalCode?: unknown } } } };
  const cause = meta?.driverAdapterError?.cause;
  return [cause?.kind, cause?.originalCode].filter(isPlainCode).join(" ");
}
