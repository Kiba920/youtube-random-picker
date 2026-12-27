import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

const entry = (videoId: string) => ({ contentDetails: { videoId } });
function video(id: string) {
  return {
    id,
    status: { privacyStatus: id === "hidden" ? "private" : "public" },
    snippet: { title: id, publishedAt: "2026-01-01T00:00:00Z" },
    contentDetails: { duration: "PT1M10S" },
  };
}

test(
  "video imports",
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
    process.env.YOUTUBE_API_KEY = "mock";
    const { pool, initializeDatabase } = await import("./database.js");
    const { syncChannel, saveChannels, channelById } =
      await import("./youtube.js");
    await pool.query("CREATE SCHEMA " + schema);
    t.after(async () => {
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
      await pool.end();
    });
    assert.equal(
      (await pool.query("SELECT current_schema()")).rows[0].current_schema,
      schema,
    );
    await initializeDatabase();
    const ids = Array.from({ length: 8 }, (_, index) => "channel" + index);
    await saveChannels(
      [...ids, "retry"].map((id) => ({
        id,
        snippet: { title: id },
        contentDetails: { relatedPlaylists: { uploads: id } },
      })),
    );

    await t.test(
      "five slots shared across channels, recent uploads first and one import per channel",
      async (t) => {
        const requested: string[] = [];
        let current = 0,
          peak = 0;
        let release!: () => void;
        const barrier = new Promise<void>((resolve) => {
          release = resolve;
        });
        const timer = setTimeout(() => release(), 2000);
        t.after(() => clearTimeout(timer));
        t.mock.method(globalThis, "fetch", async (input: URL) => {
          const { pathname, searchParams } = new URL(input);
          if (pathname.endsWith("/videos")) {
            return Response.json({
              items: searchParams.get("id")!.split(",").map(video),
            });
          }
          const id = searchParams.get("playlistId")!;
          const older = searchParams.has("pageToken");
          requested.push((older ? "old" : "new") + id);
          peak = Math.max(peak, ++current);
          if (current === 5) release();
          await barrier;
          current--;
          return Response.json({
            items: older
              ? [entry("old" + id)]
              : [entry("new" + id), entry("hidden"), entry("new" + id)],
            nextPageToken: older ? undefined : "second",
          });
        });
        const first: number[] = [];
        const jobs = ids.map((id) =>
          syncChannel({ id, uploads_id: id, synced_at: null }),
        );
        const shared = syncChannel(ids[0], {
          active: () => true,
          onBatch: (n) => first.push(n),
        });
        assert.equal(jobs[0], shared);
        assert.deepEqual(
          await Promise.all(jobs),
          ids.map(() => 2),
        );
        assert.equal(peak, 5);
        assert.deepEqual(first, [1, 1]);
        assert.equal(requested.length, 16);
        assert.ok(requested.slice(0, 8).every((key) => key.startsWith("new")));
        assert.equal(
          (await pool.query("SELECT count(*)::int AS n FROM videos")).rows[0].n,
          16,
        );
        assert.equal(
          (await pool.query("SELECT 1 FROM videos WHERE id='hidden'")).rowCount,
          0,
        );
      },
    );

    await t.test(
      "a failed refresh leaves recent videos playable and resumes beyond the first page",
      async (t) => {
        let fail = true;
        const batches: string[] = [];
        const counts: number[] = [];
        const observer = {
          active: () => true,
          onBatch: (n: number) => counts.push(n),
        };
        await pool.query(
          "UPDATE channels SET synced_at=now() WHERE id='retry'",
        );
        t.mock.method(globalThis, "fetch", async (input: URL) => {
          const { pathname, searchParams } = new URL(input);
          if (pathname.endsWith("/videos")) {
            const ids = searchParams.get("id")!;
            batches.push(ids);
            return Response.json({ items: ids.split(",").map(video) });
          }
          if (!searchParams.has("pageToken")) {
            return Response.json({
              items: [entry("latest"), entry("another")],
              nextPageToken: "past",
            });
          }
          if (fail)
            return Response.json(
              { error: { message: "quota" } },
              { status: 403 },
            );
          return Response.json({ items: [entry("older")] });
        });
        await assert.rejects(syncChannel("retry", observer), { status: 403 });
        const partial = await channelById("retry");
        assert.equal(partial?.video_count, 2);
        assert.equal(partial?.synced_at, null);
        assert.deepEqual(counts, [2]);
        fail = false;
        assert.equal(await syncChannel("retry", observer), 3);
        assert.ok((await channelById("retry"))?.synced_at);
        assert.equal(await syncChannel("retry", observer), 3);
        assert.deepEqual(batches, ["latest,another", "older"]);
        assert.deepEqual(counts, [2, 1]);
      },
    );
  },
);
