import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { OAuth2Client } from "google-auth-library";

test(
  "accounts, sessions, legacy data and private libraries",
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      "Set TEST_DATABASE_URL to run PostgreSQL integration tests",
  },
  async (t) => {
    const schema = "test_" + randomUUID().replaceAll("-", "");
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.searchParams.set("options", "-c search_path=" + schema);
    process.env.DATABASE_URL = url.href;
    const { pool, initializeDatabase, assignLibrary } =
      await import("./database.js");
    const { app } = await import("./index.js");
    await pool.query("CREATE SCHEMA " + schema);
    t.after(async () => {
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
      await pool.end();
    });
    assert.equal(
      (await pool.query("SELECT current_schema()")).rows[0].current_schema,
      schema,
    );
    // Simulate the original database before adding the account tables.
    await pool.query(`
    CREATE TABLE channels (id text PRIMARY KEY, title text, thumbnail text, uploads_id text, video_count int DEFAULT 0, synced_at timestamptz);
    CREATE TABLE videos (id text PRIMARY KEY, title text, description text, thumbnail text,
      published_at timestamptz, duration_seconds int, status text);
    CREATE TABLE draws (id bigserial PRIMARY KEY, video_id text, channel_id text, drawn_at timestamptz);
    INSERT INTO channels (id,title) VALUES ('one','One'), ('two','Two');
    INSERT INTO videos VALUES ('shared','Shared','','',now(),100,'watched'),
      ('private','Private','','',now(),100,'unwatched');
    INSERT INTO draws(video_id, drawn_at) VALUES ('shared',now());
  `);
    await initializeDatabase();
    // Recreate the prior dual-login schema with a local-only library and a Google session.
    await pool.query(`
      ALTER TABLE users DROP CONSTRAINT users_google_identity, ADD COLUMN password_hash TEXT;
      ALTER TABLE users ADD CONSTRAINT users_identity CHECK (id = 0 OR
        (email IS NOT NULL AND (password_hash IS NOT NULL OR google_sub IS NOT NULL)));
      INSERT INTO users (display_name,email,google_sub,password_hash) VALUES
        ('Legacy','legacy@example.com',NULL,'retired'),
        ('Google','existing@example.com','existing',NULL),
        ('Both','both@example.com','both','retired');
      INSERT INTO user_channels SELECT id,'one' FROM users WHERE email = 'legacy@example.com';
      INSERT INTO sessions SELECT email,id,now()+interval '1 day' FROM users WHERE id > 0;
    `);
    await initializeDatabase();
    assert.deepEqual(
      (await pool.query("SELECT token_hash FROM sessions")).rows,
      [{ token_hash: "existing@example.com" }],
    );
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM user_channels JOIN users ON user_id = id WHERE email = 'legacy@example.com'",
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM pg_attribute WHERE attrelid = 'users'::regclass AND attname = 'password_hash' AND NOT attisdropped",
        )
      ).rowCount,
      0,
    );
    await assert.rejects(
      pool.query(
        "INSERT INTO users (email,display_name) VALUES ('missing@example.com','Missing')",
      ),
      { code: "23514" },
    );
    await pool.query(
      "INSERT INTO channel_videos VALUES ('one','shared'),('two','shared'),('two','private')",
    );
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const base =
      "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api";
    async function api(
      path: string,
      cookie = "",
      body?: object,
      status = 200,
      method = body ? "POST" : "GET",
    ) {
      const response = await fetch(base + path, {
        method,
        headers: {
          cookie,
          "Content-Type": "application/json",
          Origin: "http://localhost:4200",
        },
        body: JSON.stringify(body),
      });
      const data = status === 204 ? null : ((await response.json()) as any);
      assert.equal(
        response.status,
        status,
        method + " " + path + " " + JSON.stringify(data),
      );
      const setCookie = response.headers.get("set-cookie") ?? "";
      return { data, cookie: setCookie.split(";")[0], setCookie };
    }
    await api("/channels", "", undefined, 401);
    process.env.GOOGLE_CLIENT_ID = "test.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "test-credential-only";
    process.env.YOUTUBE_API_KEY = "test-key";
    let claims = {};
    t.mock.method(OAuth2Client.prototype, "verifyIdToken", async () => ({
      getPayload: () => claims,
    }));
    async function signIn(
      sub: string,
      email: string,
      name: string,
      status = 200,
    ) {
      const config = await api("/auth/google/config");
      claims = {
        iss: "https://accounts.google.com",
        sub,
        email,
        name,
        email_verified: true,
        nonce: config.data.nonce,
      };
      return api(
        "/auth/google",
        config.cookie,
        { credential: "test-credential" },
        status,
      );
    }
    await signIn("unlinked", "legacy@example.com", "Legacy", 409);
    const alice = await signIn("alice", "Alice@EXAMPLE.com", "Alice");
    const a = alice.cookie;
    assert.match(alice.setCookie, /HttpOnly/);
    assert.match(alice.setCookie, /SameSite=Strict/);
    assert.equal(alice.data.email, "alice@example.com");
    assert.deepEqual(Object.keys(alice.data).sort(), [
      "createdAt",
      "displayName",
      "email",
      "id",
    ]);
    await t.test(
      "retired password and account linking routes cannot be used",
      async () => {
        for (const [path, method] of [
          ["/auth/register", "POST"],
          ["/auth/login", "POST"],
          ["/profile/password", "PATCH"],
          ["/profile/google", "POST"],
        ]) {
          const response = await fetch(base + path, {
            method,
            headers: { Cookie: a, "Content-Type": "application/json" },
            body: "{}",
          });
          assert.equal(response.status, 404);
          assert.equal(response.headers.get("set-cookie"), null);
        }
      },
    );
    await signIn("another-sub", "alice@example.com", "Another", 409);
    assert.equal((await api("/stats", a)).data.total, 0);
    await assignLibrary(alice.data.email);
    await initializeDatabase();
    const bob = await signIn("bob", "bob@example.com", "Bob");
    const b = bob.cookie;
    await t.test(
      "Clash draws subscriptions once and shares only finished trees on request",
      async () => {
        const path = "/clashes";
        const profile = path + "/profiles/" + alice.data.id;
        await api(path + "/current", "", undefined, 401);
        await api(path, a, {}, 400); // manual additions alone do not count
        await pool.query(
          "INSERT INTO channels (id, title) VALUES ('three', 'Three')",
        );
        await pool.query(
          "UPDATE user_channels SET subscribed = true, draw_enabled = false WHERE user_id = $1",
          [alice.data.id],
        );
        await pool.query(
          `INSERT INTO user_channels (user_id, channel_id, subscribed, manual)
           VALUES ($1, 'three', true, false)`,
          [alice.data.id],
        );
        const first = (await api(path, a, {}, 201)).data;
        const original = path + "/" + first.id;
        const restart = original + "/restart";
        await api(original + "/choices", a, { duel: 0, winner: 1 });
        await api(restart, b, { duel: 1 }, 409);
        await api(restart, a, { duel: 0 }, 409);
        await pool.query(
          "UPDATE user_channels SET subscribed = false WHERE user_id = $1 AND channel_id <> 'one'",
          [alice.data.id],
        );
        await api(restart, a, { duel: 1 }, 400);
        assert.deepEqual((await api(path + "/current", a)).data, {
          ...first,
          winners: [1],
        });
        await pool.query(
          "UPDATE user_channels SET subscribed = true WHERE user_id = $1",
          [alice.data.id],
        );
        const { data: game } = await api(restart, a, { duel: 1 }, 201);
        assert.notEqual(game.id, first.id);
        assert.deepEqual(game.winners, []);
        assert.deepEqual((await api(path + "/current", a)).data, game);
        await api(original, a, undefined, 404);
        await api(restart, a, { duel: 1 }, 409);
        const tree = path + "/" + game.id;
        const vote = tree + "/choices";
        assert.deepEqual(
          game.channels.map((c: { id: string }) => c.id).sort(),
          ["one", "three", "two"],
        );
        await api(path, a, {}, 409);
        await api(tree, a, { published: true }, 404, "PATCH");
        await api(tree, b, undefined, 404);
        await api(vote, b, { duel: 0, winner: 0 }, 409);
        await api(tree, b, undefined, 409, "DELETE");
        await api(vote, a, { duel: 0, winner: 2 }, 400);
        await api(vote, a, { duel: 0, winner: 1 });
        await api(vote, a, { duel: 0, winner: 0 }, 409);
        assert.deepEqual((await api(path + "/current", a)).data.winners, [1]);
        await pool.query("DELETE FROM channels WHERE id = 'three'");
        await api(vote, a, { duel: 1, winner: 0 }, 400);
        assert.ok((await api(vote, a, { duel: 1, winner: 1 })).data.finishedAt);
        await api(tree + "/restart", a, { duel: 2 }, 409);
        assert.equal((await api(path + "/current", a)).data, null);
        assert.equal(
          (await api(path + "/mine", a)).data[0].champion.id,
          game.channels[1].id,
        );
        await api(tree, b, undefined, 404);
        await api(profile, b, undefined, 404);
        await api(tree, b, { published: true }, 404, "PATCH");
        await api(tree, a, { published: true }, 200, "PATCH");
        const shared = (await api(profile, b)).data[0];
        assert.equal(shared.displayName, alice.data.displayName);
        assert.equal(shared.email, undefined);
        assert.equal(
          (await api(path + "/community", b)).data[0].userId,
          alice.data.id,
        );
        assert.deepEqual((await api(tree, b)).data.winners, [1, 1]);
        await api(tree, a, { published: false }, 200, "PATCH");
        await api(tree, b, undefined, 404);
        assert.deepEqual((await api(path + "/community", b)).data, []);
        const next = (await api(path, a, {}, 201)).data;
        await api(path + "/" + next.id, a, undefined, 204, "DELETE");
        const final = (await api(path, a, {}, 201)).data;
        const votes = await Promise.all(
          [0, 1].map((winner) =>
            fetch(base + path + "/" + final.id + "/choices", {
              method: "POST",
              headers: { cookie: a, "Content-Type": "application/json" },
              body: JSON.stringify({ duel: 0, winner }),
            }),
          ),
        );
        assert.deepEqual(votes.map((vote) => vote.status).sort(), [200, 409]);
        assert.equal((await api(path + "/mine", a)).data.length, 2);
        await pool.query(
          "UPDATE user_channels SET subscribed = false, draw_enabled = true WHERE user_id = $1",
          [alice.data.id],
        );
      },
    );
    await assignLibrary(bob.data.email);
    assert.deepEqual((await api("/channels", b)).data, []);
    assert.equal((await api("/stats", a)).data.watched, 1);
    assert.equal((await api("/draws", a)).data.length, 1);
    assert.equal((await api("/draws", b)).data.length, 0);
    await pool.query("INSERT INTO user_channels VALUES ($1,'one')", [
      bob.data.id,
    ]);
    assert.deepEqual((await api("/videos/shared", b)).data.channelIds, ["one"]);
    await api("/videos/private", b, undefined, 404);
    await api("/channels/two/sync", b, {}, 404);
    await api("/videos/private/status", b, { status: "ignored" }, 404, "PATCH");
    await t.test(
      "ratings are personal, optional and independent of playback status",
      async () => {
        const path = "/videos/shared/rating";
        await api("/videos/private/rating", b, { rating: 5 }, 404, "PATCH");
        for (const rating of [-1, 11, 3.5, "6", false, undefined]) {
          await api(path, b, { rating }, 400, "PATCH");
        }
        assert.equal((await api("/videos/shared", b)).data.rating, null);
        const vote = async (cookie: string, rating: number | null) =>
          (await api(path, cookie, { rating }, 200, "PATCH")).data
            .communityRating;
        const empty = { average: null, count: 0 };
        assert.deepEqual(
          (await api("/videos/shared", b)).data.communityRating,
          empty,
        );
        assert.deepEqual(await vote(b, 0), { average: 0, count: 1 });
        assert.equal((await api("/videos", b)).data[0].rating, 0);
        assert.equal((await api("/videos/shared", a)).data.rating, null);
        const shared = { average: 5, count: 2 };
        assert.deepEqual(await vote(a, 10), shared);
        assert.deepEqual(
          (await api("/videos", b)).data[0].communityRating,
          shared,
        );
        assert.deepEqual(
          (await api("/draws", a)).data[0].communityRating,
          shared,
        );
        assert.equal((await api("/draws", a)).data[0].rating, 10);
        assert.equal((await api("/videos/shared", a)).data.status, "watched");
        assert.deepEqual(await vote(b, 7), { average: 8.5, count: 2 });
        assert.deepEqual(await vote(a, null), { average: 7, count: 1 });
        assert.equal((await api("/videos/shared", a)).data.rating, null);
        assert.deepEqual(await vote(b, null), empty);
        await vote(b, 7);
      },
    );
    await api("/draw", b, { channelId: "two" }, 404);
    const drawn = (await api("/draw", b, { channelId: "one" })).data;
    assert.equal(drawn.status, "unwatched");
    assert.equal(drawn.rating, 7);
    assert.deepEqual(drawn.communityRating, { average: 7, count: 1 });
    assert.equal((await api("/draws", a)).data.length, 1);
    assert.equal(
      (
        await api(
          "/videos/status",
          b,
          { ids: ["shared", "private"], status: "ignored" },
          200,
          "PATCH",
        )
      ).data.updated,
      1,
    );
    assert.equal((await api("/videos?status=ignored", b)).data.length, 1);
    await api("/videos/reset", b, {});
    assert.equal((await api("/videos/shared", b)).data.rating, 7);
    assert.equal((await api("/videos/shared", b)).data.status, "unwatched");
    assert.equal((await api("/videos/shared", a)).data.status, "watched");
    await api("/channels/one", b, undefined, 204, "DELETE");
    assert.equal((await api("/channels", a)).data.length, 2);
    assert.equal((await api("/stats", b)).data.total, 0);
    assert.deepEqual((await api("/videos/shared", b)).data.channelIds, []);
    await api("/videos/shared/status", b, { status: "ignored" }, 200, "PATCH");
    assert.equal((await api("/draws", b)).data[0].rating, 7);
    assert.equal((await api("/draws", b)).data[0].status, "ignored");
    assert.equal((await api("/draws", a)).data[0].status, "watched");
    const staleTab = await fetch(base + "/profile", {
      method: "PATCH",
      headers: {
        Cookie: a,
        "X-Picker-User": String(bob.data.id),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ displayName: "Wrong account" }),
    });
    assert.equal(staleTab.status, 401);
    const foreign = await fetch(base + "/auth/logout", {
      method: "POST",
      headers: { Cookie: a, Origin: "http://other.example" },
    });
    assert.equal(foreign.status, 403);
    await api(
      "/profile",
      b,
      { displayName: "Bobby", id: alice.data.id },
      200,
      "PATCH",
    );
    assert.equal((await api("/auth/me", b)).data.displayName, "Bobby");
    assert.equal((await api("/auth/me", a)).data.displayName, "Alice");
    const returning = await signIn(
      "bob",
      "updated@example.com",
      "Renamed at Google",
    );
    assert.equal(returning.data.id, bob.data.id);
    assert.equal(returning.data.displayName, "Bobby");
    assert.equal((await api("/draws", returning.cookie)).data.length, 1);
    await t.test(
      "per-user draw settings also apply to shared videos and explicit channel filters",
      async () => {
        await api("/channels/two", b, { drawEnabled: false }, 404, "PATCH");
        await api("/channels/two", a, { drawEnabled: false }, 204, "PATCH");
        const stats = (await api("/stats", a)).data;
        assert.equal(stats.drawable, 0);
        assert.equal(stats.drawableIncludingWatched, 1);
        assert.equal((await api("/videos", a)).data.length, 2);
        assert.equal((await api("/videos?offset=1", a)).data.length, 1);
        await api("/draw", a, {}, 404);
        await api("/draw", a, { includeWatched: false }, 404);
        const candidates = await api(
          "/videos?drawOnly=true&status=unwatched-or-watched",
          a,
        );
        assert.deepEqual(candidates.data.map(({ id }: { id: string }) => id), [
          "shared",
        ]);
        const watched = (await api("/draw", a, { includeWatched: true })).data;
        assert.equal(watched.id, "shared");
        assert.equal(watched.status, "watched");
        await api("/draw", a, { channelId: "two", includeWatched: true }, 404);
        await api(
          "/videos/shared/status",
          a,
          { status: "ignored" },
          200,
          "PATCH",
        );
        assert.equal((await api("/stats", a)).data.drawableIncludingWatched, 0);
        assert.equal(
          (await api("/videos?drawOnly=true&status=unwatched-or-watched", a))
            .data.length,
          0,
        );
        await api("/draw", a, { includeWatched: true }, 404);
        await api(
          "/videos/shared/status",
          a,
          { status: "unwatched" },
          200,
          "PATCH",
        );
        assert.equal((await api("/stats", a)).data.drawable, 1);
        assert.equal((await api("/videos?drawOnly=true", a)).data.length, 1);
        assert.equal(
          (await api("/videos?drawOnly=true&channelId=two", a)).data.length,
          0,
        );
        await api("/draw", a, { channelId: "two" }, 404);
        assert.equal((await api("/draw", a, {})).data.id, "shared");
      },
    );
    await t.test(
      "YouTube consent, paginated import and sign-in synchronization",
      async (t) => {
        const scope = "https://www.googleapis.com/auth/youtube.readonly";
        const original = globalThis.fetch;
        let mode = "initial";
        const calls: string[] = [];
        t.mock.method(
          globalThis,
          "fetch",
          async (input: URL | string, options: RequestInit) => {
            const url = new URL(input);
            if (url.origin === new URL(base).origin)
              return original(input, options);
            assert.equal(url.host, "www.googleapis.com");
            const path = url.pathname.split("/").pop()!;
            calls.push(path);
            if (path === "subscriptions") {
              assert.equal(url.searchParams.get("mine"), "true");
              assert.equal(url.searchParams.has("key"), false);
              assert.equal(
                new Headers(options.headers).get("authorization"),
                "Bearer mocked",
              );
              if (mode === "expired")
                return new Response(null, { status: 401 });
              if (["quotaExceeded", "rateLimitExceeded", "forbidden"].includes(mode))
                return Response.json(
                  { error: { errors: [{ reason: mode }] } },
                  { status: 403 },
                );
              const second = url.searchParams.has("pageToken");
              if (mode === "failure" && second)
                return new Response(null, { status: 503 });
              const more = ["initial", "failure"].includes(mode);
              const ids =
                mode === "empty"
                  ? []
                  : second
                    ? ["three"]
                    : mode === "restore"
                      ? ["three"]
                      : ["one"];
              return Response.json({
                items: ids.map((channelId) => ({
                  snippet: { resourceId: { channelId } },
                })),
                nextPageToken: more && !second ? "more" : undefined,
                pageInfo: {
                  totalResults: more || mode === "partial" ? 2 : ids.length,
                },
              });
            }
            if (path === "channels")
              return Response.json({
                items: [
                  {
                    id: "three",
                    snippet: { title: "Three" },
                    contentDetails: {
                      relatedPlaylists: { uploads: "uploads" },
                    },
                  },
                ],
              });
            if (path === "playlistItems" && mode === "blockedServerIp")
              return Response.json(
                {
                  error: {
                    errors: [{ reason: "ipRefererBlocked" }],
                    details: [{ reason: "API_KEY_IP_ADDRESS_BLOCKED" }],
                  },
                },
                { status: 403 },
              );
            if (path === "playlistItems")
              return Response.json({
                items: [{ contentDetails: { videoId: "new" } }],
              });
            if (path === "videos")
              return Response.json({
                items: [
                  {
                    id: "new",
                    status: { privacyStatus: "public" },
                    snippet: {
                      title: "New video",
                      publishedAt: new Date().toISOString(),
                    },
                    contentDetails: { duration: "PT2M" },
                  },
                ],
              });
            throw new Error("Unexpected request");
          },
        );
        t.mock.method(
          OAuth2Client.prototype,
          "getToken",
          async ({ codeVerifier }: { codeVerifier: string }) => {
            assert.ok(codeVerifier);
            return {
              tokens: {
                scope,
                id_token: "mocked",
                refresh_token: "never-plaintext",
              },
            };
          },
        );
        t.mock.method(
          OAuth2Client.prototype,
          "getAccessToken",
          async function (this: OAuth2Client) {
            assert.equal(this.credentials.refresh_token, "never-plaintext");
            return { token: "mocked" };
          },
        );
        await pool.query("UPDATE channels SET synced_at=now()");
        async function challenge(automatic = false) {
          const challenge = await api("/youtube/connect", a, { automatic });
          const params = new URL(challenge.data.url).searchParams;
          assert.ok(params.get("scope")?.includes(scope));
          assert.equal(params.get("access_type"), "offline");
          assert.equal(params.get("code_challenge_method"), "S256");
          assert.match(challenge.setCookie, /SameSite=Lax/);
          return async (
            expected: string,
            cookie = challenge.cookie,
            query = "code=ok",
          ) => {
            const response = await fetch(
              base +
                "/youtube/callback?state=" +
                params.get("state") +
                "&" +
                query,
              { headers: { cookie }, redirect: "manual" },
            );
            assert.equal(
              response.headers.get("location"),
              "http://localhost:4200/channels?youtube=" + expected,
            );
          };
        }
        async function waitForJob(phase = "done") {
          for (let i = 0; i < 100; i++) {
            const { data } = await api("/youtube/status", a);
            if (["done", "error"].includes(data.phase)) {
              assert.equal(data.phase, phase, JSON.stringify(data));
              return data;
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          assert.fail("Synchronization timed out");
        }
        await (
          await challenge(true)
        )("denied", undefined, "error=access_denied");
        await api("/youtube/connect", a, { automatic: true }, 204);
        claims = { sub: "bob" };
        await (
          await challenge()
        )("account");
        assert.equal((await api("/youtube/status", a)).data.connected, false);
        claims = { sub: "alice" };
        const callback = await challenge();
        await callback("expired", "");
        await callback("connected");
        await callback("expired");
        await api("/youtube/connect", a, { automatic: true }, 204);
        const progress = await waitForJob();
        assert.equal(progress.completed, 2);
        assert.equal(progress.importedVideos, 1);
        assert.deepEqual(calls, [
          "subscriptions",
          "subscriptions",
          "channels",
          "playlistItems",
          "videos",
        ]);
        const saved = (
          await pool.query("SELECT refresh_token FROM youtube_connections")
        ).rows[0];
        assert.notEqual(saved.refresh_token, "never-plaintext");
        assert.equal((await api("/channels", a)).data.length, 3);
        assert.equal((await api("/channels", b)).data.length, 0);
        assert.equal(
          (await api("/draw", a, { channelId: "three" })).data.id,
          "new",
        );
        await api("/channels/three", a, { drawEnabled: false }, 204, "PATCH");
        for (mode of ["failure", "partial"]) {
          await api("/youtube/sync", a, {}, 202);
          await waitForJob(mode === "failure" ? "error" : "done");
          assert.equal((await api("/channels", a)).data.length, 3);
        }
        for (const [reason, message] of [
          ["quotaExceeded", /quota YouTube Data API/],
          ["rateLimitExceeded", /limite temporairement/],
          ["forbidden", /refusé l’accès à vos abonnements/],
        ] as const) {
          mode = reason;
          await api("/youtube/sync", a, {}, 202);
          const progress = await waitForJob("error");
          assert.match(progress.message, message);
          assert.equal(progress.connected, true);
          assert.equal((await api("/channels", a)).data.length, 3);
        }
        mode = "blockedServerIp";
        await pool.query("UPDATE channels SET synced_at=NULL WHERE id='one'");
        await api("/youtube/sync", a, {}, 202);
        const blocked = await waitForJob("error");
        assert.match(blocked.message, /adresse IP de sortie/);
        assert.deepEqual(blocked.diagnostic, {
          operation: "playlistItems",
          status: 403,
          reason: "API_KEY_IP_ADDRESS_BLOCKED",
        });
        await pool.query("UPDATE channels SET synced_at=now() WHERE id='one'");
        mode = "empty";
        await signIn("alice", "alice@example.com", "Alice");
        await waitForJob();
        assert.equal((await api("/channels", a)).data.length, 2);
        assert.deepEqual((await api("/videos/new", a)).data.channelIds, []);
        mode = "restore";
        await api("/youtube/sync", a, {}, 202);
        await waitForJob();
        const restored = (await api("/channels", a)).data.find(
          (row: { id: string }) => row.id === "three",
        );
        assert.equal(restored.drawEnabled, false);
        mode = "expired";
        await api("/youtube/sync", a, {}, 202);
        assert.equal((await waitForJob("error")).connected, false);
        assert.equal((await api("/auth/me", a)).data.id, alice.data.id);
        await challenge(true);
        await api("/youtube/connection", a, undefined, 204, "DELETE");
        await api("/youtube/connect", a, { automatic: true }, 204);
        assert.equal((await api("/channels", a)).data.length, 2);
        assert.equal((await api("/youtube/status", a)).data.imported, false);
      },
    );
    await api("/auth/logout", a, {}, 204);
    await api("/auth/me", a, undefined, 401);
    await pool.query(
      "UPDATE sessions SET expires_at = now() WHERE user_id = $1",
      [bob.data.id],
    );
    await api("/auth/me", b, undefined, 401);
  },
);
