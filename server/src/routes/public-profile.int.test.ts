import request, { type Response } from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { createApp, type AuthConfig } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";

const APP_ORIGIN = "http://localhost:5173";
const PUBLIC_BASE_URL = "https://snap.example";
// A fixed, obviously fake signing key: never a real secret.
const AUTH: AuthConfig = {
  key: new TextEncoder().encode("test-only-public-profile-key-0123456789abcde"),
  appOrigin: APP_ORIGIN,
  secureCookie: false,
};

type Session = { userId: string; cookie: string };

describe("GET /api/profiles/:username (real snapurl_test database)", () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let alice: Session;
  let bob: Session;

  beforeAll(async () => {
    prisma = await getTestPrisma();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    app = createApp({
      prisma,
      auth: AUTH,
      links: { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 1000 },
      clickBuffer: { record: () => {} },
    });
    alice = await newUser("alice@mail.example");
    bob = await newUser("bob@mail.example");
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  // Created directly, as in links.int.test.ts.
  async function newUser(email: string): Promise<Session> {
    const user = await prisma.user.create({ data: { email, name: "Private Name", passwordHash: "not-a-real-hash" } });
    const token = await signSessionToken(AUTH, { userId: user.id, tokenVersion: 0 });
    return { userId: user.id, cookie: `${SESSION_COOKIE_NAME}=${token}` };
  }

  const view = (username: string) => request(app).get(`/api/profiles/${username}`);
  // Saves on top of whatever is stored, like a page that has just loaded the profile.
  const save = async (who: Session, changes: object = {}) => {
    const { userId, profile } = (await request(app).get("/api/profile").set("Cookie", who.cookie)).body;
    return request(app)
      .put("/api/profile")
      .set("Origin", APP_ORIGIN)
      .set("Cookie", who.cookie)
      .send({ username: "alice", displayName: null, bio: null, isPublic: true, basedOn: { userId, profile }, ...changes });
  };
  const publish = (who: Session, username: string) => prisma.profile.create({ data: { userId: who.userId, username, isPublic: true } });
  const addLink = (who: Session, shortCode: string, data: object = {}) =>
    prisma.link.create({
      data: { userId: who.userId, shortCode, originalUrl: `https://${shortCode}.example/private?token=1`, profileTitle: `T ${shortCode}`, ...data },
    });
  const shown = (shortCode: string) => ({ title: `T ${shortCode}`, shortUrl: `${PUBLIC_BASE_URL}/${shortCode}`, destination: `${shortCode}.example` });
  const titles = async (username: string) => (await view(username)).body.links.map((link: { title: string }) => link.title);
  // Everything a client can compare, except the time.
  const visible = ({ status, text, headers }: Response) => {
    const { date: _date, ...rest } = headers;
    return { status, text, headers: rest };
  };
  const expectFixedNotFound = async (res: Response) => {
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Profile not found" });
    expect(res.headers).toMatchObject({ "cache-control": "no-store", "x-robots-tag": "noindex" });
    expect(visible(res)).toEqual(visible(await view("nobody")));
  };

  describe("which profiles are public", () => {
    it("follows the owner's choice at once, and is private by default", async () => {
      await expectFixedNotFound(await view("alice")); // no profile yet
      await prisma.profile.create({ data: { userId: alice.userId, username: "alice" } });
      await expectFixedNotFound(await view("alice")); // created, but never published

      await save(alice, { displayName: "Alice", bio: "One\nTwo" });
      const res = await view("alice");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ username: "alice", displayName: "Alice", bio: "One\nTwo", links: [] });
      expect(res.headers).toMatchObject({ "cache-control": "no-store", "x-robots-tag": "noindex" });

      await save(alice, { isPublic: false });
      await expectFixedNotFound(await view("alice"));
      // Not even a client that still has the page's ETag gets a 304.
      await expectFixedNotFound(await view("alice").set("If-None-Match", res.headers.etag!));
    });

    it("gives private, old and malformed names the same 404", async () => {
      await addLink(alice, "trip");
      await save(alice, { username: "first" });
      await save(alice, { username: "second" });
      await prisma.profile.create({ data: { userId: bob.userId, username: "bob" } });
      expect((await view("second")).status).toBe(200);

      for (const name of ["first", "bob", "-bob", "bob%0A", "%zz", "second%00", "second/x"]) await expectFixedNotFound(await view(name));
    });

    it("finds a name in any letter case", async () => {
      await publish(alice, "alice");

      expect((await view("ALICE")).body.username).toBe("alice");
    });
  });

  describe("which links are shown", () => {
    beforeEach(() => publish(alice, "alice"));

    it("shows titled, unexpired links, newest first, and nothing private", async () => {
      const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 12, minute));
      await prisma.profile.update({ where: { userId: alice.userId }, data: { previousUsernames: ["oldname"] } });
      await addLink(alice, "old", { createdAt: at(1) });
      const newest = await addLink(alice, "new", { createdAt: at(2), expiresAt: new Date(Date.now() + 60_000) });
      await addLink(alice, "untitled", { profileTitle: null });
      await addLink(alice, "expired", { expiresAt: new Date(Date.now() - 1000) });

      const res = await view("alice");

      expect(res.body).toEqual({ username: "alice", displayName: null, bio: null, links: [shown("new"), shown("old")] });
      const secrets = ["mail.example", "Private Name", "hash", "oldname", "private", "token", "untitled", "expired", alice.userId, newest.id];
      for (const secret of secrets) expect(res.text + JSON.stringify(res.headers), secret).not.toContain(secret);
    });

    it("follows every change to a link at once", async () => {
      const { id } = await addLink(alice, "trip");
      const change = (data: object) => prisma.link.update({ where: { id }, data });
      expect(await titles("alice")).toEqual(["T trip"]);

      await change({ expiresAt: new Date(Date.now() - 1) });
      expect(await titles("alice")).toEqual([]);
      await change({ expiresAt: new Date(Date.now() + 60_000) });
      expect(await titles("alice")).toEqual(["T trip"]);

      await change({ originalUrl: "https://user:pw@other.example:8443/secret" });
      expect((await view("alice")).body.links[0].destination).toBe("other.example:8443");

      await change({ profileTitle: null });
      expect(await titles("alice")).toEqual([]);
    });

    it("forgets a deleted link, even when someone reuses its alias", async () => {
      const { id } = await addLink(alice, "trip");
      await prisma.link.delete({ where: { id } });
      expect(await titles("alice")).toEqual([]);

      await addLink(alice, "trip", { profileTitle: null });
      expect(await titles("alice")).toEqual([]);
      await prisma.link.deleteMany();
      await addLink(bob, "trip");
      expect(await titles("alice")).toEqual([]);
    });

    it("never mixes two users", async () => {
      await publish(bob, "alice-b");
      await addLink(alice, "a-link");
      await addLink(bob, "b-link");

      expect(await titles("alice")).toEqual(["T a-link"]);
      expect(await titles("alice-b")).toEqual(["T b-link"]);
    });
  });

  describe("the request", () => {
    beforeEach(async () => {
      await publish(alice, "alice");
      await prisma.profile.create({ data: { userId: bob.userId, username: "bob" } });
      await addLink(alice, "trip");
    });

    it("gets the same answer with any cookie or none", async () => {
      const [page, missing] = [visible(await view("alice")), visible(await view("bob"))];
      expect([page.status, missing.status]).toEqual([200, 404]);

      for (const cookie of [alice.cookie, bob.cookie, `${SESSION_COOKIE_NAME}=broken`]) {
        expect(visible(await view("alice").set("Cookie", cookie))).toEqual(page);
        expect(visible(await view("bob").set("Cookie", cookie))).toEqual(missing);
      }
    });

    it("ignores forged Host headers", async () => {
      const res = await view("alice").set("Host", "evil.example").set("X-Forwarded-Host", "evil.example");

      expect(res.body.links).toEqual([shown("trip")]);
      expect(res.text + JSON.stringify(res.headers)).not.toContain("evil.example");
    });

    it("has a limit that leaves redirects, login and the owner's profile alone", async () => {
      for (let i = 0; i < 60; i++) expect((await view(i % 2 ? "alice" : "bob")).status).toBe(i % 2 ? 200 : 404);
      expect((await view("alice")).status).toBe(429);

      expect((await request(app).get("/trip")).status).toBe(302);
      expect((await request(app).post("/api/auth/login").set("Origin", APP_ORIGIN).send({})).status).toBe(400);
      expect((await request(app).get("/api/profile").set("Cookie", alice.cookie)).status).toBe(200);
      expect((await save(alice)).status).toBe(200);
    });
  });

  // As in profile.int.test.ts: real locks, held until PostgreSQL reports who waits.
  describe("with locked tables", () => {
    beforeEach(async () => {
      await publish(alice, "alice");
      await addLink(alice, "trip");
      await addLink(alice, "shop");
    });

    const waitingForLocks = async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
      const [row] = await tx.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      return row?.waiting;
    };
    // .then() makes supertest send at once.
    const send = (req: request.Test) => req.then((res) => res);
    // Stops a request between its two queries, commits `change`, and lets it finish.
    async function changeBetweenQueries(change: (tx: Prisma.TransactionClient) => Promise<unknown>) {
      let sent: Promise<Response> | undefined;
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`LOCK TABLE links IN ACCESS EXCLUSIVE MODE`;
          sent = send(view("alice"));
          await expect.poll(() => waitingForLocks(tx)).toBe(1);
          await change(tx);
        },
        { timeout: 10_000 },
      );
      return sent!;
    }

    it("never reads users, clicks or link_analyses", async () => {
      let own: Promise<Response> | undefined;
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`LOCK TABLE users, clicks, link_analyses IN ACCESS EXCLUSIVE MODE`;
          expect((await view("alice")).body.links).toHaveLength(2);
          expect((await view("nobody")).status).toBe(404);
          expect(await waitingForLocks(tx)).toBe(0);

          // The check itself works: the owner's request reads users, so it waits.
          own = send(request(app).get("/api/profile").set("Cookie", alice.cookie));
          await expect.poll(() => waitingForLocks(tx)).toBe(1);
        },
        { timeout: 4_000 },
      );
      expect((await own!).status).toBe(200);
    });

    // A known limitation: the request that already read the profile may finish.
    it("hides a profile made private from every request that starts afterwards", async () => {
      const inFlight = await changeBetweenQueries((tx) =>
        tx.profile.update({ where: { userId: alice.userId }, data: { isPublic: false } }),
      );

      expect(inFlight.status).toBe(200);
      for (const res of await Promise.all(Array.from({ length: 5 }, () => send(view("alice"))))) await expectFixedNotFound(res);
    });

    it.each([
      ["hidden", (tx: Prisma.TransactionClient) => tx.link.update({ where: { shortCode: "trip" }, data: { profileTitle: null } })],
      ["expired", (tx: Prisma.TransactionClient) => tx.link.update({ where: { shortCode: "trip" }, data: { expiresAt: new Date(Date.now() - 60_000) } })],
      ["deleted", (tx: Prisma.TransactionClient) => tx.link.delete({ where: { shortCode: "trip" } })],
    ])("leaves out a link that is %s while the request runs", async (_label, change) => {
      const res = await changeBetweenQueries(change);

      expect(res.body.links).toEqual([shown("shop")]);
    });

    it("still shows only the owner's links when the username changes while the request runs", async () => {
      const res = await changeBetweenQueries((tx) =>
        tx.profile.update({ where: { userId: alice.userId }, data: { username: "alicia", previousUsernames: ["alice"] } }),
      );

      expect(res.body.links).toHaveLength(2);
      await expectFixedNotFound(await view("alice"));
      expect((await view("alicia")).status).toBe(200);
    });
  });
});
