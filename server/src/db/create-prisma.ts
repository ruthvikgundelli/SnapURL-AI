import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";

// Builds a Prisma client that talks to PostgreSQL through the `pg` driver.
// Only index.ts creates the real one and passes it into createApp(); there is
// no global client, so tests can pass a fake or build their own.
//
// Creating the client opens no connection: the pg pool connects on the first
// query. The server therefore starts, and /api/health answers, even while
// PostgreSQL is down.
export function createPrismaClient(databaseUrl: string): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: databaseUrl,
    // Give up on an unreachable server after 5 s instead of waiting indefinitely.
    // shortcut: this bounds connecting only, not a query that hangs on an open connection; add a statement/query timeout if a hung database is ever observed.
    connectionTimeoutMillis: 5_000,
    // @prisma/adapter-pg sends and parses timestamps without a UTC offset, so the
    // session must run in UTC, whatever the server's own TimeZone setting is.
    options: "-c TimeZone=UTC",
  });
  return new PrismaClient({ adapter });
}
