import type { Prisma, PrismaClient, Profile } from "../generated/prisma/client.js";
import { USERNAME_IN_ADDRESS, type SaveProfileInput } from "./profile-schemas.js";

// Business logic for profiles. Routes handle HTTP; this module handles the database.
// The user id always comes from the session, except in getPublicProfile.

const MAX_PREVIOUS_USERNAMES = 3;
// The key of the lock for username changes. Any fixed number works, as long as
// nothing else in this database uses the same one.
export const USERNAME_LOCK = 6_000_001;

export class UsernameTakenError extends Error {
  constructor() {
    super("This username is already taken");
    this.name = "UsernameTakenError";
  }
}

export class TooManyUsernamesError extends Error {
  constructor() {
    super("You can't add another username. You can still go back to an earlier one.");
    this.name = "TooManyUsernamesError";
  }
}

export class ProfileChangedError extends Error {
  constructor() {
    super("Your profile has changed. Load it again before saving.");
    this.name = "ProfileChangedError";
  }
}

// Only these columns are returned: never the old usernames.
const OWNER_FIELDS = { username: true, displayName: true, bio: true, isPublic: true } as const;
export type OwnerProfile = Pick<Profile, keyof typeof OWNER_FIELDS>;

export interface ProfileLink {
  title: string;
  shortUrl: string;
  destination: string | null;
}

// Everything a visitor sees.
export interface PublicProfile {
  username: string;
  displayName: string | null;
  bio: string | null;
  links: ProfileLink[];
}

// Null until the first save.
export function getOwnProfile(prisma: PrismaClient, userId: string): Promise<OwnerProfile | null> {
  return prisma.profile.findUnique({ where: { userId }, select: OWNER_FIELDS });
}

// What anyone may see, without a session. Null for a malformed, unknown or private
// name alike, so callers cannot tell them apart. It reads only profiles and links.
export async function getPublicProfile(prisma: PrismaClient, name: string, publicBaseUrl: string): Promise<PublicProfile | null> {
  if (!USERNAME_IN_ADDRESS.test(name)) return null;
  const profile = await prisma.profile.findFirst({
    where: { username: name.toLowerCase(), isPublic: true },
    select: { userId: true, username: true, displayName: true, bio: true },
  });
  if (profile === null) return null;
  const { userId, ...fields } = profile; // the id finds the links and is never returned
  return { ...fields, links: await listProfileLinks(prisma, userId, publicBaseUrl) };
}

// Creates or replaces the whole profile. Locking the owner's row makes their own
// saves run one at a time, so each one sees the profile the previous one left.
//
// Locks are always taken in this order: the owner's row in users, then the lock for
// username changes, then the profile's row. The comparison needs no lock of its own.
// It must stay after the first lock, or a save could change the profile in between.
export async function saveProfile(
  prisma: PrismaClient,
  userId: string,
  { basedOn, ...input }: SaveProfileInput,
): Promise<OwnerProfile> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
    const current = await tx.profile.findUnique({ where: { userId } });
    if (!isSameProfile(current, basedOn.profile)) throw new ProfileChangedError();
    const data =
      current?.username === input.username
        ? input
        : { ...input, previousUsernames: await takeUsername(tx, userId, current, input.username) };
    return tx.profile.upsert({ where: { userId }, create: { ...data, userId }, update: data, select: OWNER_FIELDS });
  });
}

// Compares everything the owner can see and change. Null means no profile yet.
function isSameProfile(current: OwnerProfile | null, loaded: OwnerProfile | null): boolean {
  if (current === null || loaded === null) return current === loaded;
  return (Object.keys(OWNER_FIELDS) as (keyof OwnerProfile)[]).every((field) => current[field] === loaded[field]);
}

// Checks that the user may take the name, and returns their new list of old names:
// without the name being taken, and with the one being left at the end. Old names
// stay reserved for their owner.
//
// The lock lets one username change at a time in the whole database, until the
// transaction ends. The unique index covers current names only, so without the
// lock someone could take and leave the name between this check and the save.
async function takeUsername(
  tx: Prisma.TransactionClient,
  userId: string,
  current: Profile | null,
  username: string,
): Promise<string[]> {
  const previous =
    current === null ? [] : [...current.previousUsernames.filter((name) => name !== username), current.username];
  if (previous.length > MAX_PREVIOUS_USERNAMES) throw new TooManyUsernamesError();

  // $executeRaw, because $queryRaw cannot read this function's void result.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${USERNAME_LOCK}::bigint)`;
  // shortcut: reads every profile, because old usernames have no index; add a GIN index
  // on previous_usernames if saving a new username becomes slow
  const taken = await tx.profile.findFirst({
    where: { userId: { not: userId }, OR: [{ username }, { previousUsernames: { has: username } }] },
    select: { userId: true },
  });
  if (taken !== null) throw new UsernameTakenError();
  return previous;
}

// The links on a user's profile, newest first: those with a title that have not
// expired. At most 50, because link-service.ts limits the titles.
export async function listProfileLinks(prisma: PrismaClient, userId: string, publicBaseUrl: string): Promise<ProfileLink[]> {
  const links = await prisma.link.findMany({
    where: { userId, profileTitle: { not: null }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    select: { shortCode: true, originalUrl: true, profileTitle: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return links.map((link) => ({
    title: link.profileTitle!,
    shortUrl: `${publicBaseUrl}/${link.shortCode}`,
    destination: displayedDestination(link.originalUrl),
  }));
}

// The host a browser would visit, with the port if it is unusual. Nothing else of
// the URL is shown, because its path or query can contain private data.
export function displayedDestination(originalUrl: string): string | null {
  const url = URL.parse(originalUrl);
  return url !== null && (url.protocol === "http:" || url.protocol === "https:") ? url.host : null;
}
