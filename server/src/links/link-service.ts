import { Prisma, type Link, type PrismaClient } from "../generated/prisma/client.js";
import type { CreateLinkInput } from "./link-schemas.js";
import { generateShortCode } from "./short-code.js";

// Business logic for links. Routes handle HTTP; this module handles the database.

const MAX_CODE_ATTEMPTS = 5;

export class AliasTakenError extends Error {
  constructor() {
    super("This alias is already taken");
    this.name = "AliasTakenError";
  }
}

// What a link looks like outside the server: never userId or updatedAt.
export interface LinkResponse {
  id: string;
  code: string;
  shortUrl: string;
  originalUrl: string;
  expiresAt: Date | null;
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
    prisma.link.create({ data: { userId, shortCode, originalUrl: input.url } });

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

export function toLinkResponse(link: Link, publicBaseUrl: string): LinkResponse {
  return {
    id: link.id,
    code: link.shortCode,
    shortUrl: `${publicBaseUrl}/${link.shortCode}`,
    originalUrl: link.originalUrl,
    expiresAt: link.expiresAt,
    createdAt: link.createdAt,
  };
}
