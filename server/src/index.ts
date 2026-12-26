import "dotenv/config";
import express from "express";
import cors from "cors";
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import {
  normalizeChannelInput,
  parseDuration,
  chooseRandom,
  type VideoStatus,
} from "./core.js";

const dbPath = resolve(process.env.DB_PATH ?? "./data/picker.sqlite");
mkdirSync(dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.exec(`CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY,title TEXT NOT NULL,thumbnail TEXT NOT NULL DEFAULT '',uploads_id TEXT NOT NULL,video_count INTEGER NOT NULL DEFAULT 0,synced_at TEXT);
CREATE TABLE IF NOT EXISTS videos(id TEXT PRIMARY KEY,title TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',thumbnail TEXT NOT NULL DEFAULT '',published_at TEXT NOT NULL,duration_seconds INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'unwatched' CHECK(status IN ('unwatched','watched','ignored')));
CREATE TABLE IF NOT EXISTS channel_videos(channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,PRIMARY KEY(channel_id,video_id));
CREATE TABLE IF NOT EXISTS draws(id INTEGER PRIMARY KEY AUTOINCREMENT,video_id TEXT NOT NULL REFERENCES videos(id),channel_id TEXT,drawn_at TEXT NOT NULL);`);

type YT<T> = { items?: T[]; nextPageToken?: string };
async function youtube<T>(
  path: string,
  params: Record<string, string>,
): Promise<YT<T>> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key)
    throw Object.assign(
      new Error(
        "Configurez YOUTUBE_API_KEY dans server/.env pour accéder à YouTube.",
      ),
      { status: 503 },
    );
  const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  Object.entries({ ...params, key }).forEach(([k, v]) =>
    url.searchParams.set(k, v),
  );
  const response = await fetch(url);
  const data = (await response.json()) as { error?: { message?: string } };
  if (!response.ok)
    throw Object.assign(
      new Error(data.error?.message ?? "Erreur YouTube Data API."),
      { status: response.status },
    );
  return data as YT<T>;
}
const app = express();
app.use(cors({ origin: "http://localhost:4200" }));
app.use(express.json({ limit: "1mb" }));
const query = z.object({
  channelId: z.string().optional(),
  status: z.enum(["unwatched", "watched", "ignored", "all"]).default("all"),
  minDuration: z.coerce.number().min(0).default(0),
  maxDuration: z.coerce.number().min(0).default(86400),
  excludeShorts: z.coerce.boolean().default(false),
  q: z.string().default(""),
});
const statusBody = z.object({
  status: z.enum(["unwatched", "watched", "ignored"]),
});
const videoColumns = `v.id,v.title,v.description,v.thumbnail,v.published_at AS publishedAt,v.duration_seconds AS durationSeconds,v.status`;
app.get("/api/health", (_req, res) =>
  res.json({ ok: true, youtubeConfigured: !!process.env.YOUTUBE_API_KEY }),
);
app.get("/api/channels", (_req, res) =>
  res.json(db.prepare("SELECT * FROM channels ORDER BY title").all()),
);
app.get("/api/stats", (_req, res) => {
  const videos = db
    .prepare(
      `SELECT COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN status='unwatched' THEN 1 ELSE 0 END),0) AS unwatched,
    COALESCE(SUM(CASE WHEN status='watched' THEN 1 ELSE 0 END),0) AS watched,
    COALESCE(SUM(CASE WHEN status='ignored' THEN 1 ELSE 0 END),0) AS ignored
    FROM videos`,
    )
    .get() as {
    total: number;
    unwatched: number;
    watched: number;
    ignored: number;
  };
  const draws = (
    db.prepare("SELECT COUNT(*) AS total FROM draws").get() as { total: number }
  ).total;
  res.json({ ...videos, draws });
});
app.post("/api/channels", async (req, res, next) => {
  try {
    const { input } = z
      .object({ input: z.string().min(2).max(300) })
      .parse(req.body);
    const parsed = normalizeChannelInput(input);
    const params: Record<string, string> = {
      part: "snippet,contentDetails",
      [parsed.type === "id" ? "id" : "forHandle"]: parsed.value,
    };
    let response = await youtube<any>("channels", params);
    if (!response.items?.length && parsed.type === "handle")
      response = await youtube<any>("channels", {
        part: "snippet,contentDetails",
        forUsername: parsed.value,
      });
    const c = response.items?.[0];
    if (!c)
      return res
        .status(404)
        .json({ error: "Chaîne introuvable ou non publique." });
    db.prepare(
      `INSERT INTO channels(id,title,thumbnail,uploads_id) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,thumbnail=excluded.thumbnail,uploads_id=excluded.uploads_id`,
    ).run(
      c.id,
      c.snippet.title,
      c.snippet.thumbnails?.medium?.url ??
        c.snippet.thumbnails?.default?.url ??
        "",
      c.contentDetails.relatedPlaylists.uploads,
    );
    await sync(c.id);
    res
      .status(201)
      .json(db.prepare("SELECT * FROM channels WHERE id=?").get(c.id));
  } catch (e) {
    next(e);
  }
});
async function sync(channelId: string) {
  const channel = db
    .prepare("SELECT * FROM channels WHERE id=?")
    .get(channelId) as any;
  if (!channel)
    throw Object.assign(new Error("Chaîne introuvable."), { status: 404 });
  let token = "",
    ids: string[] = [];
  const known = new Set(
    (
      db
        .prepare("SELECT video_id FROM channel_videos WHERE channel_id=?")
        .all(channelId) as { video_id: string }[]
    ).map((row) => row.video_id),
  );
  do {
    const page = await youtube<any>("playlistItems", {
      part: "snippet,contentDetails",
      playlistId: channel.uploads_id,
      maxResults: "50",
      ...(token ? { pageToken: token } : {}),
    });
    const pageIds = (page.items ?? [])
      .map((i) => i.contentDetails?.videoId ?? i.snippet?.resourceId?.videoId)
      .filter(Boolean) as string[];
    const firstKnown = pageIds.findIndex((id) => known.has(id));
    ids.push(...(firstKnown < 0 ? pageIds : pageIds.slice(0, firstKnown)));
    if (firstKnown >= 0) break;
    token = page.nextPageToken ?? "";
  } while (token);
  const link = db.prepare(
    "INSERT OR IGNORE INTO channel_videos(channel_id,video_id) VALUES(?,?)",
  );
  const put = db.prepare(
    `INSERT INTO videos(id,title,description,thumbnail,published_at,duration_seconds) VALUES(@id,@title,@description,@thumbnail,@published_at,@duration_seconds) ON CONFLICT(id) DO UPDATE SET title=excluded.title,description=excluded.description,thumbnail=excluded.thumbnail,published_at=excluded.published_at,duration_seconds=excluded.duration_seconds`,
  );
  for (let i = 0; i < ids.length; i += 50) {
    const details = await youtube<any>("videos", {
      part: "snippet,contentDetails,status",
      id: ids.slice(i, i + 50).join(","),
    });
    const tx = db.transaction((items: any[]) => {
      for (const v of items) {
        if (v.status?.privacyStatus !== "public") continue;
        put.run({
          id: v.id,
          title: v.snippet.title,
          description: v.snippet.description,
          thumbnail:
            v.snippet.thumbnails?.medium?.url ??
            v.snippet.thumbnails?.default?.url ??
            "",
          published_at: v.snippet.publishedAt,
          duration_seconds: parseDuration(v.contentDetails.duration),
        });
        link.run(channelId, v.id);
      }
    });
    tx(details.items ?? []);
  }
  const count = (
    db
      .prepare("SELECT COUNT(*) n FROM channel_videos WHERE channel_id=?")
      .get(channelId) as any
  ).n;
  db.prepare("UPDATE channels SET video_count=?,synced_at=? WHERE id=?").run(
    count,
    new Date().toISOString(),
    channelId,
  );
  return count;
}
app.post("/api/channels/:id/sync", async (req, res, next) => {
  try {
    res.json({ videoCount: await sync(req.params.id) });
  } catch (e) {
    next(e);
  }
});
app.delete("/api/channels/:id", (req, res) => {
  db.prepare("DELETE FROM channels WHERE id=?").run(req.params.id);
  res.status(204).end();
});
app.get("/api/videos", (req, res, next) => {
  try {
    const f = query.parse(req.query);
    const where: string[] = [];
    const args: unknown[] = [];
    if (f.channelId) {
      where.push(
        "EXISTS(SELECT 1 FROM channel_videos cv WHERE cv.video_id=v.id AND cv.channel_id=?)",
      );
      args.push(f.channelId);
    }
    if (f.status !== "all") {
      where.push("v.status=?");
      args.push(f.status);
    }
    if (f.excludeShorts) where.push("v.duration_seconds>60");
    where.push("v.duration_seconds>=? AND v.duration_seconds<=?");
    args.push(f.minDuration, f.maxDuration);
    if (f.q) {
      where.push("(v.title LIKE ? OR v.description LIKE ?)");
      args.push(`%${f.q}%`, `%${f.q}%`);
    }
    const rows = db
      .prepare(
        `SELECT DISTINCT ${videoColumns}, GROUP_CONCAT(cv.channel_id) AS channelIds FROM videos v LEFT JOIN channel_videos cv ON cv.video_id=v.id ${where.length ? "WHERE " + where.join(" AND ") : ""} GROUP BY v.id ORDER BY v.published_at DESC`,
      )
      .all(...args);
    res.json(
      rows.map((v: any) => ({
        ...v,
        channelIds: v.channelIds?.split(",") ?? [],
      })),
    );
  } catch (e) {
    next(e);
  }
});
app.get("/api/videos/:id", (req, res, next) => {
  try {
    const row = db
      .prepare(
        `SELECT ${videoColumns}, GROUP_CONCAT(cv.channel_id) AS channelIds FROM videos v LEFT JOIN channel_videos cv ON cv.video_id=v.id WHERE v.id=? GROUP BY v.id`,
      )
      .get(req.params.id) as any;
    if (!row) return res.status(404).json({ error: "Vidéo introuvable." });
    res.json({ ...row, channelIds: row.channelIds?.split(",") ?? [] });
  } catch (e) {
    next(e);
  }
});
app.patch("/api/videos/:id/status", (req, res, next) => {
  try {
    const b = statusBody.parse(req.body);
    const r = db
      .prepare("UPDATE videos SET status=? WHERE id=?")
      .run(b.status, req.params.id);
    if (!r.changes)
      return res.status(404).json({ error: "Vidéo introuvable." });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});
app.patch("/api/videos/status", (req, res, next) => {
  try {
    const b = z
      .object({
        ids: z.array(z.string()).min(1).max(500),
        status: z.enum(["unwatched", "watched", "ignored"]),
      })
      .parse(req.body);
    const tx = db.transaction(() => {
      const stmt = db.prepare("UPDATE videos SET status=? WHERE id=?");
      for (const id of b.ids) stmt.run(b.status, id);
    });
    tx();
    res.json({ updated: b.ids.length });
  } catch (e) {
    next(e);
  }
});
app.post("/api/videos/reset", (_req, res) => {
  res.json({
    updated: db.prepare("UPDATE videos SET status='unwatched'").run().changes,
  });
});
app.post("/api/draw", (req, res, next) => {
  try {
    const f = query.parse(req.body ?? {});
    const where = [
      "v.status='unwatched'",
      "v.duration_seconds>=?",
      "v.duration_seconds<=?",
    ];
    const args: unknown[] = [f.minDuration, f.maxDuration];
    if (f.channelId) {
      where.push(
        "EXISTS(SELECT 1 FROM channel_videos cv WHERE cv.video_id=v.id AND cv.channel_id=?)",
      );
      args.push(f.channelId);
    }
    if (f.excludeShorts) where.push("v.duration_seconds>60");
    const base = `SELECT DISTINCT ${videoColumns} FROM videos v WHERE ${where.join(" AND ")}`;
    const cutoff = new Date(Date.now() - 30 * 86400000).toISOString();
    let candidates = db
      .prepare(
        `${base} AND v.id NOT IN (SELECT video_id FROM draws WHERE drawn_at>=?)`,
      )
      .all(...args, cutoff) as any[];
    if (!candidates.length) candidates = db.prepare(base).all(...args) as any[];
    const video = chooseRandom(candidates);
    if (!video)
      return res
        .status(404)
        .json({ error: "Aucune vidéo disponible avec ces filtres." });
    db.prepare(
      "INSERT INTO draws(video_id,channel_id,drawn_at) VALUES(?,?,?)",
    ).run(video.id, f.channelId ?? null, new Date().toISOString());
    res.json(video);
  } catch (e) {
    next(e);
  }
});
app.get("/api/draws", (_req, res) =>
  res.json(
    db
      .prepare(
        `SELECT d.id,d.video_id AS videoId,d.channel_id AS channelId,d.drawn_at AS drawnAt,${videoColumns.replaceAll("v.", "v.")} FROM draws d JOIN videos v ON v.id=d.video_id ORDER BY d.id DESC LIMIT 200`,
      )
      .all(),
  ),
);
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const e = err as Error & { status?: number };
    if (e instanceof z.ZodError)
      return res
        .status(400)
        .json({ error: "Données invalides.", details: e.issues });
    res.status(e.status ?? 500).json({ error: e.message ?? "Erreur interne." });
  },
);
const port = Number(process.env.PORT ?? 3000);
app.listen(port, () =>
  console.log(`API YouTube Random Picker: http://localhost:${port}/api`),
);
