import { Prisma, type Link, type PrismaClient } from "../generated/prisma/client.js";
import { encodeCursor, type Cursor } from "./cursor.js";
import type { CreateLinkInput, UpdateLinkInput } from "./link-schemas.js";
import { generateShortCode } from "./short-code.js";

// Business logic for links. Routes handle HTTP; this module handles the database.

const MAX_CODE_ATTEMPTS = 5;
const MAX_PROFILE_LINKS = 50;

export class AliasTakenError extends Error {
  constructor() {
    super("This alias is already taken");
    this.name = "AliasTakenError";
  }
}

export class ProfileFullError extends Error {
  constructor() {
    super(`Your profile already shows ${MAX_PROFILE_LINKS} links. Remove one before adding another.`);
    this.name = "ProfileFullError";
  }
}

// What a link looks like to its owner: never userId or updatedAt.
export interface LinkResponse {
  id: string;
  code: string;
  shortUrl: string;
  originalUrl: string;
  expiresAt: Date | null;
  profileTitle: string | null;
  createdAt: Date;
}

// Links' only unique column besides the generated id is short_code, so a
// unique-constraint error on insert means the code is taken.
const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

// Inputs are already validated and normalised by link-schemas.ts. There is no
// lookup before inserting: the unique index decides, even for simultaneous requests.
export async function createLink(prisma: PrismaClient, userId: string, input: CreateLinkInput): Promise<Link> {
  const insert = (shortCode: string) =>
    prisma.link.create({ data: { userId, shortCode, originalUrl: input.url, expiresAt: input.expiresAt } });

  if (input.alias !== undefined) {
    try {
      return await insert(input.alias);
    } catch (error) {
      throw isUniqueViolation(error) ? new AliasTakenError() : error;
    }
  }

  // A random code clashes rarely (36^7 codes), so try a fresh one a few times.
  for (let attempt = 1; attempt <= MAX_CODE_ATTEMPTS; attempt++) {
    try {
      return await insert(generateShortCode());
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new Error(`Could not generate a unique short code after ${MAX_CODE_ATTEMPTS} attempts`);
}

// One page of the caller's links, newest first: (createdAt DESC, id DESC), which
// the (user_id, created_at DESC, id DESC) index serves in order. One extra row
// is fetched to learn whether another page exists. The owner always comes from
// the session (userId), never from the cursor.
export async function listLinks(
  prisma: PrismaClient,
  userId: string,
  { limit, cursor }: { limit: number; cursor: Cursor | null },
): Promise<{ links: Link[]; nextCursor: string | null }> {
  // Rows after the cursor: createdAt < c OR (createdAt = c AND id < cid),
  // written as createdAt <= c AND (createdAt < c OR id < cid), the same
  // condition, so that createdAt <= c can bound the index scan.
  const after =
    cursor === null
      ? {}
      : { createdAt: { lte: cursor.createdAt }, OR: [{ createdAt: { lt: cursor.createdAt } }, { id: { lt: cursor.id } }] };

  const rows = await prisma.link.findMany({
    where: { userId, ...after },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });

  const links = rows.slice(0, limit);
  const last = links.at(-1);
  const nextCursor = rows.length > limit && last !== undefined ? encodeCursor(last) : null;
  return { links, nextCursor };
}

// Every query below matches both id and userId, so another user's link behaves
// exactly like a missing one (M3). "Not found" is null or false.
export function getLink(prisma: Prisma.TransactionClient, userId: string, id: string): Promise<Link | null> {
  return prisma.link.findFirst({ where: { id, userId } });
}

// Only setting a title can fill the profile, so only that needs the limit.
export function updateLink(
  prisma: PrismaClient,
  userId: string,
  id: string,
  changes: UpdateLinkInput,
): Promise<Link | null> {
  if (typeof changes.profileTitle !== "string") return writeLink(prisma, userId, id, changes);
  return prisma.$transaction(async (tx) => {
    await requireProfileRoom(tx, userId, id);
    return writeLink(tx, userId, id, changes);
  });
}

// Keeps the limit exact for simultaneous requests: locking the owner's row makes
// their title changes run one at a time, and the count is a separate statement, so
// it sees what the previous one committed. NO KEY UPDATE does not block creating
// links. Links that have expired count, because their expiry can be extended.
async function requireProfileRoom(tx: Prisma.TransactionClient, userId: string, id: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
  // A missing or foreign link is reported as not found, whether or not there is room.
  if ((await getLink(tx, userId, id)) === null) return;
  const others = await tx.link.count({ where: { userId, profileTitle: { not: null }, id: { not: id } } });
  if (others >= MAX_PROFILE_LINKS) throw new ProfileFullError();
}

// Writes only the fields given (Prisma skips undefined; null clears expiresAt or
// profileTitle). The short code never changes. Then re-read, which is null if the
// link was deleted in between.
async function writeLink(
  prisma: Prisma.TransactionClient,
  userId: string,
  id: string,
  changes: UpdateLinkInput,
): Promise<Link | null> {
  const data = { originalUrl: changes.url, expiresAt: changes.expiresAt, profileTitle: changes.profileTitle };
  const { count } = await prisma.link.updateMany({ where: { id, userId }, data });
  if (count === 0) return null;
  return getLink(prisma, userId, id);
}

// A hard delete. The link's clicks go with it through the database's
// ON DELETE CASCADE, and its code becomes free to reuse.
export async function deleteLink(prisma: PrismaClient, userId: string, id: string): Promise<boolean> {
  const { count } = await prisma.link.deleteMany({ where: { id, userId } });
  return count === 1;
}

export function toLinkResponse(link: Link, publicBaseUrl: string): LinkResponse {
  return {
    id: link.id,
    code: link.shortCode,
    shortUrl: `${publicBaseUrl}/${link.shortCode}`,
    originalUrl: link.originalUrl,
    expiresAt: link.expiresAt,
    profileTitle: link.profileTitle,
    createdAt: link.createdAt,
  };
}
