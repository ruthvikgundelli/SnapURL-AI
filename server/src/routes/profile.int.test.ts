import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getTestPrisma, resetDatabase } from "../../test/test-db.js";
import { createApp, type AuthConfig } from "../app.js";
import { SESSION_COOKIE_NAME } from "../auth/cookies.js";
import { signSessionToken } from "../auth/tokens.js";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { USERNAME_LOCK } from "../profiles/profile-service.js";

const APP_ORIGIN = "http://localhost:5173";
const PUBLIC_BASE_URL = "https://snap.example";
// A fixed, obviously fake signing key: never a real secret.
const AUTH: AuthConfig = {
  key: new TextEncoder().encode("test-only-profile-routes-key-0123456789abcde"),
  appOrigin: APP_ORIGIN,
  secureCookie: false,
};
const TAKEN = { error: "This username is already taken" };
const CHANGED = { error: "Your profile has changed. Load it again before saving." };
const TOO_MANY_NAMES = { error: "You can't add another username. You can still go back to an earlier one." };

type Session = { userId: string; cookie: string };
type BasedOn = { userId: string; profile: object | null };

describe("GET and PUT /api/profile (real snapurl_test database)", () => {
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

  const bodyWith = (changes: object = {}) => ({ username: "alice", displayName: null, bio: null, isPublic: false, ...changes });
  const get = (who: Session) => request(app).get("/api/profile").set("Cookie", who.cookie);
  // What a page that has just loaded this user's profile would send back.
  const loadedBy = async (who: Session): Promise<BasedOn> => ({
    userId: who.userId,
    profile: await prisma.profile.findUnique({
      where: { userId: who.userId },
      select: { username: true, displayName: true, bio: true, isPublic: true },
    }),
  });
  // Based on what is stored now, unless the test says otherwise.
  const put = async (who: Session, changes: object = {}, basedOn?: BasedOn) => {
    const body = { ...bodyWith(changes), basedOn: basedOn ?? (await loadedBy(who)) };
    return request(app).put("/api/profile").set("Origin", APP_ORIGIN).set("Cookie", who.cookie).send(body);
  };
  // Every profile row, with updated_at and the id of the transaction that wrote it.
  const allRows = () => prisma.$queryRaw`SELECT *, xmin::text AS written_by FROM profiles ORDER BY user_id`;
  const stored = (who: Session) => prisma.profile.findUnique({ where: { userId: who.userId } });
  // A profile with a history, written directly.
  const seed = (who: Session, username: string, previousUsernames: string[] = []) =>
    prisma.profile.create({ data: { userId: who.userId, username, previousUsernames } });
  const names = async (who: Session) => {
    const profile = await stored(who);
    return profile && [profile.username, profile.previousUsernames];
  };

  describe("reading and saving", () => {
    it("returns a null profile before the first save", async () => {
      const res = await get(alice);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ userId: alice.userId, profile: null, profileUrl: null, links: [] });
      expect(res.headers["cache-control"]).toBe("no-store");
    });

    it("saves a profile and returns the same body from PUT and GET", async () => {
      const res = await put(alice, { username: " Alice ", displayName: " Alice A. ", bio: "One\r\nTwo", isPublic: true });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        userId: alice.userId,
        profile: { username: "alice", displayName: "Alice A.", bio: "One\nTwo", isPublic: true },
        profileUrl: `${APP_ORIGIN}/u/alice`,
        links: [],
      });
      expect(res.headers["cache-control"]).toBe("no-store");
      expect((await get(alice)).body).toEqual(res.body);
      expect(await stored(alice)).toMatchObject({ username: "alice", previousUsernames: [] });
    });

    it("replaces every field, so an empty one is cleared", async () => {
      await put(alice, { displayName: "Alice", bio: "I run.", isPublic: true });

      const res = await put(alice, { displayName: "", bio: "  " });

      expect(res.body.profile).toEqual({ username: "alice", displayName: null, bio: null, isPublic: false });
      expect((await get(alice)).body).toEqual(res.body);
    });

    it.each([
      ["a missing field", { isPublic: undefined }, "isPublic"],
      ["no basedOn", { basedOn: undefined }, "basedOn"],
      ["a basedOn without its user", { basedOn: { profile: null } }, "basedOn.userId"],
      ["a basedOn without its profile", { basedOn: { userId: "0190d6f6-0000-7000-8000-000000000001" } }, "basedOn.profile"],
      ["a reserved username", { username: "Admin" }, "username"],
      ["a non-ASCII username", { username: "\u212Aelvin" }, "username"],
      ["a NUL in the display name", { displayName: "secret\u0000" + "x" }, "displayName"],
      ["a tab in the bio", { bio: "secret\tvalue" }, "bio"],
      ["a tab before the display name", { displayName: "\tsecret" }, "displayName"],
      ["a tab after the display name", { displayName: "secret\t" }, "displayName"],
      ["a display name that is only a tab", { displayName: "\t" }, "displayName"],
      ["a display name that is only a line break", { displayName: "\n" }, "displayName"],
      ["a tab before the bio", { bio: "\tsecret" }, "bio"],
      ["a tab after the bio", { bio: "secret\t" }, "bio"],
      ["a bio that is only a tab", { bio: "\t" }, "bio"],
      ["a bio of only line breaks", { bio: "\r\n\n\r" }, "bio"],
      ["a bio of only invisible characters", { bio: "\u200b" }, "bio"],
    ])("returns 400 for %s, without repeating it, and changes nothing", async (_label, changes, path) => {
      await put(alice, { displayName: "Alice", bio: "I run." });
      const before = await stored(alice);

      const body = { ...bodyWith(), basedOn: await loadedBy(alice), ...changes };
      const res = await request(app).put("/api/profile").set("Origin", APP_ORIGIN).set("Cookie", alice.cookie).send(body);

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request body");
      expect(res.body.issues.map((issue: { path: string }) => issue.path)).toEqual([path]);
      expect(res.text).not.toContain("secret");
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(await stored(alice)).toEqual(before);
    });
  });

  describe("access", () => {
    it("returns 401 without a session", async () => {
      const read = await request(app).get("/api/profile");
      const save = await request(app).put("/api/profile").set("Origin", APP_ORIGIN).send(bodyWith());

      for (const res of [read, save]) {
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: "Authentication required" });
        expect(res.headers["cache-control"]).toBe("no-store");
      }
      expect(await prisma.profile.count()).toBe(0);
    });

    it.each([["a foreign Origin", "https://evil.example"], ["no Origin", undefined]])("returns 403 for PUT with %s", async (_label, origin) => {
      const req = request(app).put("/api/profile").set("Cookie", alice.cookie);
      const res = await (origin === undefined ? req : req.set("Origin", origin)).send(bodyWith());

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Request origin not allowed" });
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(await prisma.profile.count()).toBe(0);
    });

    it("refuses a user id or old usernames in the body, and changes nobody's profile", async () => {
      await seed(alice, "alice", ["ally"]);
      await seed(bob, "bob");
      const before = [await stored(alice), await stored(bob)];

      for (const extra of [{ userId: bob.userId }, { previousUsernames: [] }]) {
        expect((await put(alice, { bio: "Changed", ...extra })).status).toBe(400);
      }
      expect([await stored(alice), await stored(bob)]).toEqual(before);
    });

    it("keeps two users apart, and returns no email, name, foreign id or old username", async () => {
      await seed(alice, "alice", ["ally"]);
      await seed(bob, "bob", ["bobby"]);
      await prisma.link.create({ data: { userId: bob.userId, shortCode: "bobs", originalUrl: "https://bob.example/", profileTitle: "Bob's" } });

      const saved = await put(alice, { bio: "Mine" });
      const read = await get(alice);

      for (const res of [saved, read]) {
        expect(res.body).toEqual({
          userId: alice.userId,
          profile: { username: "alice", displayName: null, bio: "Mine", isPublic: false },
          profileUrl: `${APP_ORIGIN}/u/alice`,
          links: [],
        });
        for (const secret of ["bob", "mail.example", "Private Name", "ally", bob.userId, "hash"]) {
          expect(res.text.toLowerCase()).not.toContain(secret.toLowerCase());
        }
      }
      expect((await get(bob)).body.profile.username).toBe("bob");
      expect((await stored(bob))?.bio).toBeNull();
    });
  });

  describe("the list of links", () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 12, minute));
    const addLink = (shortCode: string, data: object = {}) =>
      prisma.link.create({
        data: { userId: alice.userId, shortCode, originalUrl: `https://${shortCode}.example/private?token=1`, profileTitle: `T ${shortCode}`, ...data },
      });
    const shown = (shortCode: string) => ({
      title: `T ${shortCode}`,
      shortUrl: `${PUBLIC_BASE_URL}/${shortCode}`,
      destination: `${shortCode}.example`,
    });

    it("has titled, unexpired links, newest first, before and after the first save", async () => {
      await addLink("old", { createdAt: at(1) });
      await addLink("new", { createdAt: at(3), expiresAt: new Date(Date.now() + 60_000) });
      await addLink("tie-1", { createdAt: at(2), id: "0190d6f6-0000-7000-8000-000000000001" });
      await addLink("tie-2", { createdAt: at(2), id: "0190d6f6-0000-7000-8000-000000000002" });
      await addLink("hidden", { profileTitle: null });
      await addLink("expired", { expiresAt: new Date(Date.now() - 1000) });
      const links = ["new", "tie-2", "tie-1", "old"].map(shown);

      expect((await get(alice)).body).toMatchObject({ profile: null, links });
      expect((await put(alice)).body.links).toEqual(links);
    });

    it("ignores forged Host headers, for GET and PUT", async () => {
      await addLink("blog");
      const normal = await put(alice);
      const forge = (req: request.Test) =>
        req.set("Cookie", alice.cookie).set("Host", "evil.example").set("X-Forwarded-Host", "evil.example");

      const read = await forge(request(app).get("/api/profile"));
      const save = await forge(request(app).put("/api/profile").set("Origin", APP_ORIGIN)).send({
        ...bodyWith(),
        basedOn: await loadedBy(alice),
      });

      for (const res of [read, save]) {
        expect(res.status).toBe(200);
        expect(res.body).toEqual(normal.body);
        expect(res.body.links).toEqual([shown("blog")]);
        expect(res.text + JSON.stringify(res.headers)).not.toContain("evil.example");
      }
    });
  });

  describe("the profile address", () => {
    it("uses the configured origin, whatever the Host headers say", async () => {
      const appOrigin = "https://snapurl.example";
      const configured = createApp({
        prisma,
        auth: { ...AUTH, appOrigin },
        links: { publicBaseUrl: PUBLIC_BASE_URL, createLimitPerMinute: 1000 },
        clickBuffer: { record: () => {} },
      });
      const forge = (req: request.Test) =>
        req
          .set("Cookie", alice.cookie)
          .set("Host", "evil.example")
          .set("X-Forwarded-Host", "evil.example")
          .set("X-Forwarded-Proto", "ftp")
          .set("Forwarded", "host=evil.example");

      const save = await forge(request(configured).put("/api/profile").set("Origin", appOrigin)).send({
        ...bodyWith({ username: "Alice" }),
        basedOn: await loadedBy(alice),
      });
      const read = await forge(request(configured).get("/api/profile"));

      for (const res of [save, read]) {
        expect(res.status).toBe(200);
        expect(res.body.profileUrl).toBe("https://snapurl.example/u/alice");
        expect(res.text + JSON.stringify(res.headers)).not.toContain("evil.example");
      }
    });
  });

  // A save says which account and profile its form was loaded from.
  describe("a save based on something else", () => {
    const LOADED = { username: "alice", displayName: "Alice", bio: "I run.", isPublic: true };
    const expectRefused = (res: request.Response) => {
      expect(res.status).toBe(412);
      expect(res.body).toEqual(CHANGED);
      expect(res.headers["cache-control"]).toBe("no-store");
    };

    it("refuses a form loaded by another user, and changes neither profile", async () => {
      await seed(alice, "alice");
      await seed(bob, "bob");
      const before = await allRows();

      expectRefused(await put(bob, { username: "alicia", bio: "Alice's text", isPublic: true }, await loadedBy(alice)));

      expect(await allRows()).toEqual(before);
    });

    // Only the user id differs here: both profiles are null.
    it("refuses a form loaded by another user when neither has a profile", async () => {
      expectRefused(await put(bob, {}, await loadedBy(alice)));

      expect(await prisma.profile.count()).toBe(0);
    });

    it("does not count another user's form towards either limit", async () => {
      const aliceForm = await loadedBy(alice);
      for (let i = 0; i < 11; i++) expectRefused(await put(bob, {}, aliceForm));

      for (let i = 1; i <= 10; i++) expect((await put(bob, { username: "bob" })).status, `save ${i}`).toBe(200);
      expect((await put(alice)).status).toBe(200);
    });

    it.each([
      ["username", "alicia"],
      ["displayName", "Alicia"],
      ["displayName", null],
      ["bio", "I swim."],
      ["bio", null],
      ["isPublic", false],
    ])("refuses it when %s has become %j, and writes nothing", async (field, value) => {
      await prisma.profile.create({ data: { userId: alice.userId, ...LOADED, [field]: value } });
      const before = await allRows();

      expectRefused(await put(alice, { ...LOADED, bio: "New" }, { userId: alice.userId, profile: LOADED }));

      expect(await allRows()).toEqual(before);
    });

    it("refuses a first save when a profile exists, and an edit when none does", async () => {
      expectRefused(await put(alice, LOADED, { userId: alice.userId, profile: LOADED }));
      expect(await prisma.profile.count()).toBe(0);

      await seed(alice, "alice");
      const before = await allRows();
      expectRefused(await put(alice, LOADED, { userId: alice.userId, profile: null }));
      expect(await allRows()).toEqual(before);
    });

    it("accepts the profile exactly as GET returned it", async () => {
      await put(alice, { username: "Alice", displayName: " Zoë 👋 ", bio: "One\r\n\r\nTwo", isPublic: true });
      const { userId, profile } = (await get(alice)).body;

      expect((await put(alice, { bio: "New" }, { userId, profile })).status).toBe(200);
    });

    it("accepts a profile that was changed and changed back", async () => {
      await put(alice, LOADED);
      const loaded = await loadedBy(alice);
      await put(alice, { ...LOADED, isPublic: false });
      await put(alice, LOADED);

      expect((await put(alice, { ...LOADED, bio: "New" }, loaded)).status).toBe(200);
    });

    it("is not disturbed by a link's title", async () => {
      await seed(alice, "alice");
      const loaded = await loadedBy(alice);
      const link = await prisma.link.create({ data: { userId: alice.userId, shortCode: "a-link", originalUrl: "https://example.com/" } });
      const title = request(app).patch(`/api/links/${link.id}`).set("Origin", APP_ORIGIN).set("Cookie", alice.cookie);
      expect((await title.send({ profileTitle: "Shown" })).status).toBe(200);

      expect((await put(alice, { bio: "New" }, loaded)).status).toBe(200);
    });

    // So an outdated form doesn't learn which names exist.
    it("is refused before the username is looked up", async () => {
      await seed(alice, "alice");
      await seed(bob, "bob");

      expectRefused(await put(alice, { username: "bob" }, { userId: alice.userId, profile: null }));
    });
  });

  describe("changing the username", () => {
    it("keeps old names in order, allows going back, and stops at four names", async () => {
      const steps: [string, number, [string, string[]]][] = [
        ["alice", 200, ["alice", []]],
        ["bob", 200, ["bob", ["alice"]]],
        ["alice", 200, ["alice", ["bob"]]],
        ["charlie", 200, ["charlie", ["bob", "alice"]]],
        ["dave", 200, ["dave", ["bob", "alice", "charlie"]]],
        ["erin", 409, ["dave", ["bob", "alice", "charlie"]]],
        ["bob", 200, ["bob", ["alice", "charlie", "dave"]]],
        ["BOB", 200, ["bob", ["alice", "charlie", "dave"]]],
      ];
      for (const [username, status, expected] of steps) {
        const res = await put(alice, { username });
        expect(res.status, username).toBe(status);
        if (status === 409) expect(res.body).toEqual(TOO_MANY_NAMES);
        expect(await names(alice), username).toEqual(expected);
      }

      for (const username of ["Bob", "alice", "charlie", "dave"]) {
        const res = await put(bob, { username });
        expect(res.status, username).toBe(409);
        expect(res.body, username).toEqual(TAKEN);
      }
      expect(await stored(bob)).toBeNull();
      expect((await put(bob, { username: "erin" })).status).toBe(200); // refused for Alice, so still free
    });

    it("changes nothing else when the username is refused", async () => {
      await seed(alice, "alice");
      await seed(bob, "bob", ["bobby"]);
      const before = await stored(alice);

      const res = await put(alice, { username: "bobby", bio: "Changed", isPublic: true });

      expect(res.status).toBe(409);
      expect(res.body).toEqual(TAKEN);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(await stored(alice)).toEqual(before);
    });

    // So a user who can't add a name anyway doesn't learn which names exist.
    it("reports the limit before looking whether the name is taken", async () => {
      await seed(alice, "alice", ["one", "two", "three"]);
      await seed(bob, "bob");

      expect((await put(alice, { username: "bob" })).body).toEqual(TOO_MANY_NAMES);
    });
  });

  // Every test holds a real database lock until PostgreSQL reports that the
  // requests are waiting for it, so they certainly overlap.
  describe("simultaneous requests", () => {
    const statusCounts = (responses: { status: number }[]) => {
      const counts: Record<number, number> = {};
      for (const { status } of responses) counts[status] = (counts[status] ?? 0) + 1;
      return counts;
    };
    // As in links.int.test.ts: clearing the snapshot gives a fresh answer each time.
    const waitingForLocks = async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
      const [row] = await tx.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      return row?.waiting;
    };
    const holdUsernames = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(${USERNAME_LOCK}::bigint)`;
    const holdOwner = (tx: Prisma.TransactionClient, who: Session) =>
      tx.$queryRaw`SELECT id FROM users WHERE id = ${who.userId}::uuid FOR NO KEY UPDATE`;
    // Sends the requests while `hold` keeps its lock, and lets go once `waiting` of them wait.
    async function whileHeld(
      hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
      waiting: number,
      send: () => ReturnType<typeof put>[],
      beforeRelease: (tx: Prisma.TransactionClient) => Promise<unknown> = async () => {},
    ) {
      let sent: ReturnType<typeof put>[] = [];
      await prisma.$transaction(
        async (tx) => {
          await hold(tx);
          sent = send();
          await expect.poll(() => waitingForLocks(tx)).toBe(waiting);
          await beforeRelease(tx);
        },
        { timeout: 10_000 },
      );
      return Promise.all(sent);
    }

    it("gives a free name to exactly one of 10 users", async () => {
      const users = await Promise.all(Array.from({ length: 10 }, (_, i) => newUser(`user${i}@mail.example`)));

      // 9, because the pool has 10 connections and this test holds one.
      const responses = await whileHeld(holdUsernames, 9, () => users.map((user) => put(user, { username: "nova" })));

      expect(statusCounts(responses)).toEqual({ 200: 1, 409: 9 });
      for (const res of responses.filter((r) => r.status === 409)) expect(res.body).toEqual(TAKEN);
      expect(await prisma.profile.count()).toBe(1);
    });

    // The unique index alone would allow this: "nova" is nobody's current name at the end.
    it("refuses a name that someone took and left while the request waited", async () => {
      await seed(bob, "bob");

      const [res] = await whileHeld(
        holdUsernames,
        1,
        () => [put(alice, { username: "nova" })],
        async (tx) => {
          await tx.profile.update({ where: { userId: bob.userId }, data: { username: "nova", previousUsernames: ["bob"] } });
          await tx.profile.update({ where: { userId: bob.userId }, data: { username: "bobby", previousUsernames: ["bob", "nova"] } });
        },
      );

      expect(res!.status).toBe(409);
      expect(await stored(alice)).toBeNull();
    });

    it("refuses both of two users who swap names, without a deadlock", async () => {
      await seed(alice, "alice");
      await seed(bob, "bob");

      const responses = await whileHeld(holdUsernames, 2, () => [put(alice, { username: "bob" }), put(bob, { username: "alice" })]);

      expect(statusCounts(responses)).toEqual({ 409: 2 });
      expect([await names(alice), await names(bob)]).toEqual([["alice", []], ["bob", []]]);
    });

    // The form was loaded while the profile was public. The change commits after the
    // request has started, so only a comparison made after the wait can notice it.
    it("keeps a profile private when that was saved while an older form waited", async () => {
      await prisma.profile.create({ data: { userId: alice.userId, username: "alice", isPublic: true } });
      const loaded = await loadedBy(alice);

      const [res] = await whileHeld(
        (tx) => holdOwner(tx, alice),
        1,
        () => [put(alice, { bio: "New", isPublic: true }, loaded)],
        (tx) => tx.profile.update({ where: { userId: alice.userId }, data: { isPublic: false } }),
      );

      expect(res!.status).toBe(412);
      expect(res!.body).toEqual(CHANGED);
      expect(await stored(alice)).toMatchObject({ isPublic: false, bio: null });
    });

    it("accepts only one of two saves based on the same profile", async () => {
      await seed(alice, "alice");
      const loaded = await loadedBy(alice);

      const responses = await whileHeld((tx) => holdOwner(tx, alice), 2, () => [
        put(alice, { bio: "First" }, loaded),
        put(alice, { bio: "Second" }, loaded),
      ]);

      expect(statusCounts(responses)).toEqual({ 200: 1, 412: 1 });
      expect((await stored(alice))?.bio).toBe(responses.find((res) => res.status === 200)?.body.profile.bio);
    });

    // The comparison comes before the lock for all username changes, so an outdated
    // form never waits for it or holds up other users.
    it("refuses an outdated rename without waiting for other users' username changes", async () => {
      await seed(alice, "alice");

      const [waited] = await whileHeld(
        holdUsernames,
        1,
        () => [put(bob, { username: "bob" })],
        async () => expect((await put(alice, { username: "nova" }, { userId: alice.userId, profile: null })).status).toBe(412),
      );

      expect(waited!.status).toBe(200);
      expect(await names(alice)).toEqual(["alice", []]);
    });

    it("lets a user with 3 names add only one of two new ones", async () => {
      await seed(alice, "alice", ["one", "two"]);

      const responses = await whileHeld((tx) => holdOwner(tx, alice), 2, () => [
        put(alice, { username: "three" }),
        put(alice, { username: "four" }),
      ]);

      // The second one is refused as outdated, before the limit of names is reached.
      expect(statusCounts(responses)).toEqual({ 200: 1, 412: 1 });
      const added = responses.find((res) => res.status === 200)?.body.profile.username;
      expect(await names(alice)).toEqual([added, ["one", "two", "alice"]]);
    });

    it("accepts only one of two first saves by one user", async () => {
      const responses = await whileHeld((tx) => holdOwner(tx, alice), 2, () => [
        put(alice, { username: "one" }),
        put(alice, { username: "two" }),
      ]);

      expect(statusCounts(responses)).toEqual({ 200: 1, 412: 1 });
      const saved = responses.find((res) => res.status === 200)?.body.profile.username;
      expect(await names(alice)).toEqual([saved, []]);
    });

    it("saves without waiting for other users' username changes when the name stays the same", async () => {
      await seed(alice, "alice");

      const [waited] = await whileHeld(
        holdUsernames,
        1,
        () => [put(bob, { username: "bob" })],
        async () => expect((await put(alice, { bio: "Saved" })).status).toBe(200),
      );

      expect(waited!.status).toBe(200);
      expect((await stored(alice))?.bio).toBe("Saved");
    });

    it("waits for a title change by the same user, but not by another", async () => {
      await seed(alice, "alice");
      await seed(bob, "bob");
      const link = await prisma.link.create({ data: { userId: alice.userId, shortCode: "a-link", originalUrl: "https://example.com/" } });
      const changeTitle = () =>
        request(app).patch(`/api/links/${link.id}`).set("Origin", APP_ORIGIN).set("Cookie", alice.cookie).send({ profileTitle: "Shown" }).then((res) => res);
      let save: ReturnType<typeof put> | undefined;

      // Holding the link's row stops a real title change halfway: it has locked
      // Alice's row and waits to write the title. Her save must then wait for it.
      const [titled] = await whileHeld(
        (tx) => tx.$queryRaw`SELECT id FROM links WHERE id = ${link.id}::uuid FOR UPDATE`,
        1,
        () => [changeTitle()],
        async (tx) => {
          save = put(alice, { bio: "Waited" });
          await expect.poll(() => waitingForLocks(tx)).toBe(2);
          expect((await put(bob, { username: "bobby" })).status).toBe(200);
          expect(await waitingForLocks(tx)).toBe(2);
        },
      );
      const saved = await save!;

      expect([titled!.status, saved.status]).toEqual([200, 200]);
      // The save ran after the title change was committed, so it lists the link.
      expect(saved.body.links.map((shown: { title: string }) => shown.title)).toEqual(["Shown"]);
      expect((await stored(alice))?.bio).toBe("Waited");
    });
  });

  describe("the limit of 10 saves per minute", () => {
    it("answers the 11th with 429 and Retry-After, and leaves reading, titles and other users alone", async () => {
      await seed(bob, "bob");
      const link = await prisma.link.create({ data: { userId: alice.userId, shortCode: "a-link", originalUrl: "https://example.com/" } });
      // A taken name counts too, which limits trying out names.
      expect((await put(alice, { username: "bob" })).status).toBe(409);
      for (let i = 2; i <= 10; i++) expect((await put(alice, { bio: `Save ${i}` })).status, `save ${i}`).toBe(200);

      const res = await put(alice, { bio: "Save 11" });

      expect(res.status).toBe(429);
      expect(res.body).toEqual({ error: "Too many requests, please try again later" });
      expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
      expect(Number(res.headers["retry-after"])).toBeLessThanOrEqual(60);
      expect(res.headers["cache-control"]).toBe("no-store");
      expect((await stored(alice))?.bio).toBe("Save 10");

      expect((await get(alice)).status).toBe(200);
      const title = request(app).patch(`/api/links/${link.id}`).set("Origin", APP_ORIGIN).set("Cookie", alice.cookie);
      expect((await title.send({ profileTitle: "Shown" })).status).toBe(200);
      expect((await put(bob, { username: "bob" })).status).toBe(200);
    });

    it("does not count invalid requests", async () => {
      for (let i = 0; i < 11; i++) expect((await put(alice, { username: "ab" })).status).toBe(400);

      expect((await put(alice)).status).toBe(200);
    });
  });
});
