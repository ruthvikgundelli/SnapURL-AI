import { describe, expect, it, vi } from "vitest";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { AliasTakenError, createLink, toLinkResponse } from "./link-service.js";
import { SHORT_CODE_PATTERN } from "./short-code.js";

const USER_ID = "0190d6f6-0000-7000-8000-0000000000aa";
const URL_INPUT = "https://example.com/page";

// What PostgreSQL's unique index raises through Prisma (observed code: P2002).
const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });

// A stored row as Prisma returns it.
const storedLink = (shortCode: string) => ({
  id: "0190d6f6-0000-7000-8000-0000000000bb",
  userId: USER_ID,
  shortCode,
  originalUrl: URL_INPUT,
  expiresAt: null,
  profileTitle: null,
  createdAt: new Date("2026-12-16T10:00:00.000Z"),
  updatedAt: new Date("2026-12-16T10:00:00.000Z"),
});

// A fake client whose link.create runs the given results in order:
// an Error is thrown, anything else is returned.
function fakePrisma(...results: unknown[]) {
  const create = vi.fn(async ({ data }: { data: { shortCode: string } }) => {
    const next = results.shift();
    if (next instanceof Error) throw next;
    return storedLink(data.shortCode);
  });
  return { prisma: { link: { create } } as unknown as PrismaClient, create };
}

const shortCodesTried = (create: ReturnType<typeof vi.fn>) =>
  create.mock.calls.map(([args]) => (args as { data: { shortCode: string } }).data.shortCode);

describe("createLink with a random code", () => {
  it("inserts once with a generated code, the owner and the URL", async () => {
    const { prisma, create } = fakePrisma("ok");

    const link = await createLink(prisma, USER_ID, { url: URL_INPUT });

    expect(create).toHaveBeenCalledTimes(1);
    const [{ data }] = create.mock.calls[0]!;
    expect(data).toEqual({ userId: USER_ID, shortCode: link.shortCode, originalUrl: URL_INPUT });
    expect(link.shortCode).toMatch(/^[0-9a-z]{7}$/);
  });

  // No lookup before inserting: the unique index decides, and a clash means
  // another code is tried.
  it("retries with a new code after a unique-constraint clash: P2002 twice, then success", async () => {
    const { prisma, create } = fakePrisma(uniqueViolation(), uniqueViolation(), "ok");

    const link = await createLink(prisma, USER_ID, { url: URL_INPUT });

    expect(create).toHaveBeenCalledTimes(3);
    for (const code of shortCodesTried(create)) expect(code).toMatch(SHORT_CODE_PATTERN);
    expect(link.shortCode).toBe(shortCodesTried(create)[2]);
  });

  it("gives up after five clashes, so the route answers 500", async () => {
    const { prisma, create } = fakePrisma(...Array.from({ length: 6 }, uniqueViolation));

    await expect(createLink(prisma, USER_ID, { url: URL_INPUT })).rejects.toThrow(
      "Could not generate a unique short code after 5 attempts",
    );
    expect(create).toHaveBeenCalledTimes(5);
  });

  it("does not retry other database errors", async () => {
    const outage = new Error("connection refused");
    const { prisma, create } = fakePrisma(outage);

    await expect(createLink(prisma, USER_ID, { url: URL_INPUT })).rejects.toBe(outage);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("createLink with an alias", () => {
  it("inserts the alias as the code", async () => {
    const { prisma, create } = fakePrisma("ok");

    const link = await createLink(prisma, USER_ID, { url: URL_INPUT, alias: "spring-sale" });

    expect(link.shortCode).toBe("spring-sale");
    expect(shortCodesTried(create)).toEqual(["spring-sale"]);
  });

  it("throws AliasTakenError on a clash, without retrying", async () => {
    const { prisma, create } = fakePrisma(uniqueViolation(), "ok");

    await expect(createLink(prisma, USER_ID, { url: URL_INPUT, alias: "spring-sale" })).rejects.toBeInstanceOf(
      AliasTakenError,
    );
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("toLinkResponse", () => {
  it("returns only the public fields, with the full short URL", () => {
    expect(toLinkResponse(storedLink("abc1234"), "https://snap.example")).toEqual({
      id: "0190d6f6-0000-7000-8000-0000000000bb",
      code: "abc1234",
      shortUrl: "https://snap.example/abc1234",
      originalUrl: URL_INPUT,
      expiresAt: null,
      profileTitle: null,
      createdAt: new Date("2026-12-16T10:00:00.000Z"),
    });
  });
});
