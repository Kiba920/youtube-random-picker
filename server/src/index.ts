import { access } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { apiOrigin, appOrigin, clientOrigin, host, port } from "./config.js";
import { auth } from "./auth.js";
import { clashes } from "./clashes.js";
import cors from "cors";
import express from "express";
import { z } from "zod";
import { pool, initializeDatabase } from "./database.js";
import { normalizeChannelInput } from "./core.js";

import {
  youtube,
  type ChannelInfo,
  saveChannels,
  channelById,
  syncChannel,
} from "./youtube.js";
import { subscriptions, youtubeCallback } from "./subscriptions.js";

export const app = express();
const clientDirectory = fileURLToPath(
  new URL("../../client/dist/client/browser/", import.meta.url),
);
const clientIndex = join(clientDirectory, "index.html");
const communityRating = (videoId: "v.id" | "$1") => `(
  SELECT json_build_object('average', round(avg(r.rating), 1), 'count', count(*))
  FROM user_video_status r
  WHERE r.video_id = ${videoId} AND r.rating IS NOT NULL
) AS "communityRating"`;

const videoColumns = `
  v.id,
  v.title,
  v.description,
  v.thumbnail,
  v.published_at AS "publishedAt",
  v.duration_seconds AS "durationSeconds",
  v.status,
  v.rating,
  ${communityRating("v.id")}
`;

const querySchema = z.object({
  channelId: z.string().optional(),
  offset: z.coerce.number().int().nonnegative().optional(),
  drawOnly: z
    .union([z.literal("true"), z.boolean()])
    .optional()
    .transform(Boolean),
  status: z
    .enum(["unwatched", "watched", "ignored", "unwatched-or-watched", "all"])
    .default("all"),
  minDuration: z.coerce.number().min(0).default(0),
  maxDuration: z.coerce.number().min(0).default(86400),
  excludeShorts: z.coerce.boolean().default(false),
  q: z.string().default(""),
});
type VideoFilters = z.infer<typeof querySchema>;
const drawSchema = querySchema.extend({
  includeWatched: z.boolean().default(false),
});
const statusSchema = z.object({
  status: z.enum(["unwatched", "watched", "ignored"]),
});
const ratingSchema = z.object({
  rating: z.number().int().min(0).max(10).nullable(),
});

app.use(cors({ origin: clientOrigin, credentials: true }));
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  const origin = req.get("Origin");
  if (origin && origin !== clientOrigin) {
    return res.status(403).json({ error: "Origine non autorisée." });
  }
  next();
});
app.use(express.json({ limit: "64kb" }));

app.get("/api/health", async (_req, res, next) => {
  try {
    await pool.query("SELECT 1");
    res.json({
      ok: true,
      database: "postgresql",
      youtubeConfigured: !!process.env.YOUTUBE_API_KEY,
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/youtube/callback", youtubeCallback);
app.use("/api", auth);
app.use("/api/clashes", clashes);
app.use("/api/youtube", subscriptions);

app.get("/api/channels", async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT c.*, uc.draw_enabled AS "drawEnabled", uc.subscribed FROM channels c JOIN user_channels uc ON c.id = uc.channel_id
       WHERE uc.user_id = $1 AND (uc.manual OR uc.subscribed) ORDER BY c.title`,
      [res.locals.user.id],
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

app.get("/api/stats", async (_req, res, next) => {
  try {
    const [videoStats, drawCount] = await Promise.all([
      pool.query<{
        total: string;
        unwatched: string;
        drawable: string;
        drawableIncludingWatched: string;
        watched: string;
        ignored: string;
      }>(
        `
        SELECT COUNT(*)::text AS total,
          COUNT(*) FILTER (WHERE status = 'unwatched')::text AS unwatched,
          COUNT(*) FILTER (WHERE status = 'unwatched' AND draw_ids IS NOT NULL)::text AS drawable,
          COUNT(*) FILTER (WHERE status IN ('unwatched', 'watched') AND draw_ids IS NOT NULL)::text AS "drawableIncludingWatched",
          COUNT(*) FILTER (WHERE status = 'watched')::text AS watched,
          COUNT(*) FILTER (WHERE status = 'ignored')::text AS ignored
        FROM (${libraryVideos}) v
      `,
        [res.locals.user.id],
      ),
      pool.query<{ total: string }>(
        "SELECT COUNT(*)::text AS total FROM draws WHERE user_id = $1",
        [res.locals.user.id],
      ),
    ]);
    const stats = videoStats.rows[0];
    res.json({
      total: Number(stats.total),
      unwatched: Number(stats.unwatched),
      drawable: Number(stats.drawable),
      drawableIncludingWatched: Number(stats.drawableIncludingWatched),
      watched: Number(stats.watched),
      ignored: Number(stats.ignored),
      draws: Number(drawCount.rows[0].total),
    });
  } catch (error) {
    next(error);
  }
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
    let response = await youtube<ChannelInfo>("channels", params);
    if (!response.items?.length && parsed.type === "handle") {
      response = await youtube<ChannelInfo>("channels", {
        part: "snippet,contentDetails",
        forUsername: parsed.value,
      });
    }
    const channel = response.items?.[0];
    if (!channel) {
      return res
        .status(404)
        .json({ error: "Chaîne introuvable ou non publique." });
    }

    await saveChannels([channel]);
    await syncChannel(channel.id);
    await pool.query(
      "INSERT INTO user_channels (user_id, channel_id) VALUES ($1, $2) ON CONFLICT (user_id,channel_id) DO UPDATE SET manual = true",
      [res.locals.user.id, channel.id],
    );
    const savedChannel = await channelById(channel.id);
    res.status(201).json(savedChannel);
  } catch (error) {
    next(error);
  }
});

app.post("/api/channels/:id/sync", async (req, res, next) => {
  try {
    const membership = await pool.query(
      "SELECT 1 FROM user_channels WHERE user_id = $1 AND channel_id = $2 AND (manual OR subscribed)",
      [res.locals.user.id, req.params.id],
    );
    if (!membership.rowCount)
      return res.status(404).json({ error: "Chaîne introuvable." });
    res.json({ videoCount: await syncChannel(req.params.id) });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/channels/:id", async (req, res) => {
  const { drawEnabled } = z
    .object({ drawEnabled: z.boolean() })
    .parse(req.body);
  const updated = await pool.query(
    "UPDATE user_channels SET draw_enabled = $3 WHERE user_id = $1 AND channel_id = $2 AND (manual OR subscribed)",
    [res.locals.user.id, req.params.id, drawEnabled],
  );
  if (!updated.rowCount)
    return res.status(404).json({ error: "Chaîne introuvable." });
  res.sendStatus(204);
});

app.delete("/api/channels/:id", async (req, res, next) => {
  try {
    await pool.query(
      "DELETE FROM user_channels WHERE user_id = $1 AND channel_id = $2 AND NOT subscribed",
      [res.locals.user.id, req.params.id],
    );
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

// $1 always comes from the authenticated session. Aggregate only this user's channels.
const libraryVideos = `
  SELECT v.id, v.title, v.description, v.thumbnail, v.published_at, v.duration_seconds,
         membership.draw_ids, COALESCE(membership.ids, ARRAY[]::text[]) AS "channelIds",
         COALESCE(s.status, 'unwatched') AS status, s.rating
  FROM videos v
  LEFT JOIN (
    SELECT cv.video_id, array_agg(cv.channel_id) AS ids, array_agg(cv.channel_id) FILTER (WHERE uc.draw_enabled) AS draw_ids
    FROM channel_videos cv JOIN user_channels uc ON uc.channel_id = cv.channel_id
    WHERE uc.user_id = $1 AND (uc.manual OR uc.subscribed) GROUP BY cv.video_id
  ) membership ON membership.video_id = v.id
  LEFT JOIN user_video_status s ON s.video_id = v.id AND s.user_id = $1
  WHERE membership.video_id IS NOT NULL
`;
// Removed channels leave the draw history playable, outside the active library.
const playableVideos = `${libraryVideos} OR EXISTS (
  SELECT 1 FROM draws d WHERE d.user_id = $1 AND d.video_id = v.id
)`;
const videoSelection = `SELECT ${videoColumns}, v."channelIds" FROM (${libraryVideos}) v`;

function buildVideoFilters(userId: number, filters: VideoFilters) {
  const where: string[] = [];
  const values: unknown[] = [userId];
  const add = (condition: (placeholder: string) => string, value: unknown) => {
    values.push(value);
    where.push(condition(`$${values.length}`));
  };

  const drawing = filters.drawOnly;
  if (drawing) where.push("v.draw_ids IS NOT NULL");
  if (filters.channelId) {
    add(
      (placeholder) =>
        `${placeholder} = ANY(${drawing ? "v.draw_ids" : 'v."channelIds"'})`,
      filters.channelId,
    );
  }
  if (filters.status === "unwatched-or-watched") {
    where.push("v.status IN ('unwatched', 'watched')");
  } else if (filters.status !== "all") {
    add((placeholder) => `v.status = ${placeholder}`, filters.status);
  }
  if (filters.excludeShorts) where.push("v.duration_seconds > 60");
  add(
    (placeholder) => `v.duration_seconds >= ${placeholder}`,
    filters.minDuration,
  );
  add(
    (placeholder) => `v.duration_seconds <= ${placeholder}`,
    filters.maxDuration,
  );
  if (filters.q) {
    const placeholder = `$${values.length + 1}`;
    values.push(`%${filters.q}%`);
    values.push(`%${filters.q}%`);
    where.push(
      `(v.title ILIKE ${placeholder} OR v.description ILIKE $${values.length})`,
    );
  }

  return { where, values };
}

app.get("/api/videos", async (req, res, next) => {
  try {
    const filters = querySchema.parse(req.query);
    const { where, values } = buildVideoFilters(res.locals.user.id, filters);
    const page =
      !filters.drawOnly && filters.offset !== undefined
        ? `LIMIT 61 OFFSET $${values.push(filters.offset)}`
        : "";
    const result = await pool.query(
      `${videoSelection}
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY ${filters.drawOnly ? "random() LIMIT 60" : "v.published_at DESC, v.id"} ${page}`,
      values,
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

app.get("/api/videos/:id", async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT ${videoColumns}, v."channelIds" FROM (${playableVideos}) v WHERE v.id = $2`,
      [res.locals.user.id, req.params.id],
    );
    if (!result.rows[0])
      return res.status(404).json({ error: "Vidéo introuvable." });
    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

function setVideoStatuses(userId: number, ids: string[], status: string) {
  return pool.query(
    `INSERT INTO user_video_status (user_id, video_id, status)
     SELECT $1, v.id, $3 FROM (${playableVideos}) v WHERE v.id = ANY($2::text[])
     ON CONFLICT (user_id, video_id) DO UPDATE SET status = EXCLUDED.status`,
    [userId, ids, status],
  );
}

app.patch("/api/videos/:id/status", async (req, res, next) => {
  try {
    const { status } = statusSchema.parse(req.body);
    const result = await setVideoStatuses(
      res.locals.user.id,
      [req.params.id],
      status,
    );
    if (!result.rowCount)
      return res.status(404).json({ error: "Vidéo introuvable." });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/videos/:id/rating", async (req, res, next) => {
  try {
    const { rating } = ratingSchema.parse(req.body);
    const result = await pool.query(
      `INSERT INTO user_video_status (user_id, video_id, status, rating)
       SELECT $1, v.id, 'unwatched', $3 FROM (${playableVideos}) v WHERE v.id = $2
       ON CONFLICT (user_id, video_id) DO UPDATE SET rating = EXCLUDED.rating`,
      [res.locals.user.id, req.params.id, rating],
    );
    if (!result.rowCount)
      return res.status(404).json({ error: "Vidéo introuvable." });
    const summary = await pool.query(`SELECT ${communityRating("$1")}`, [
      req.params.id,
    ]);
    res.json({ rating, communityRating: summary.rows[0].communityRating });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/videos/status", async (req, res, next) => {
  try {
    const body = z
      .object({
        ids: z.array(z.string()).min(1).max(500),
        status: z.enum(["unwatched", "watched", "ignored"]),
      })
      .parse(req.body);
    const result = await setVideoStatuses(
      res.locals.user.id,
      body.ids,
      body.status,
    );
    res.json({ updated: result.rowCount });
  } catch (error) {
    next(error);
  }
});

app.post("/api/videos/reset", async (_req, res, next) => {
  try {
    const result = await pool.query(
      "UPDATE user_video_status SET status = 'unwatched' WHERE user_id = $1 AND status <> 'unwatched'",
      [res.locals.user.id],
    );
    res.json({ updated: result.rowCount ?? 0 });
  } catch (error) {
    next(error);
  }
});

app.post("/api/draw", async (req, res, next) => {
  try {
    const filters = drawSchema.parse(req.body ?? {});
    const { where, values } = buildVideoFilters(res.locals.user.id, {
      ...filters,
      drawOnly: true,
      status: filters.includeWatched ? "unwatched-or-watched" : "unwatched",
    });
    const selection = `${videoSelection}
      WHERE ${where.join(" AND ")} ORDER BY random() LIMIT 1`;
    const recentWhere = [
      ...where,
      `v.id NOT IN (
        SELECT video_id FROM draws WHERE user_id = $1 AND drawn_at >= $${values.length + 1}
      )`,
    ];
    const recent = await pool.query(
      `${videoSelection}
       WHERE ${recentWhere.join(" AND ")} ORDER BY random() LIMIT 1`,
      [...values, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)],
    );
    const fallback = recent.rows.length
      ? recent.rows
      : (await pool.query(selection, values)).rows;
    const video = fallback[0];
    if (!video) {
      return res
        .status(404)
        .json({ error: "Aucune vidéo disponible avec ces filtres." });
    }

    await pool.query(
      "INSERT INTO draws (user_id, video_id, channel_id, drawn_at) VALUES ($1, $2, $3, $4)",
      [res.locals.user.id, video.id, filters.channelId ?? null, new Date()],
    );
    res.json(video);
  } catch (error) {
    next(error);
  }
});

app.get("/api/draws", async (_req, res, next) => {
  try {
    const result = await pool.query(
      `
      SELECT d.id,
        d.video_id AS "videoId",
        d.channel_id AS "channelId",
        d.drawn_at AS "drawnAt",
        v.title,
        v.thumbnail,
        v.published_at AS "publishedAt",
        v.duration_seconds AS "durationSeconds",
        COALESCE(s.status, 'unwatched') AS status,
        s.rating,
        ${communityRating("v.id")}
      FROM draws d
      JOIN videos v ON v.id = d.video_id
      LEFT JOIN user_video_status s ON s.video_id = d.video_id AND s.user_id = d.user_id
      WHERE d.user_id = $1
      ORDER BY d.id DESC
      LIMIT 200
    `,
      [res.locals.user.id],
    );
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

if (appOrigin) {
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Route API inconnue." });
  });
  app.use(express.static(clientDirectory, { redirect: false }));
  app.get("/{*route}", (req, res, next) => {
    if (extname(req.path) || !req.accepts("html")) return next();
    res.sendFile(clientIndex);
  });
}

app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const err = error as Error & { status?: number };
    if (err instanceof z.ZodError) {
      return res
        .status(400)
        .json({ error: "Données invalides.", details: err.issues });
    }
    if (!err.status) {
      console.error(err);
      return res.status(500).json({ error: "Erreur interne." });
    }
    res
      .status(err.status ?? 500)
      .json({ error: err.message ?? "Erreur interne." });
  },
);

async function start() {
  if (appOrigin) await access(clientIndex);
  await initializeDatabase();
  app.listen(port, host, () => console.log(`API TubePick — ${apiOrigin}/api`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  void start().catch((error: unknown) => {
    console.error("Impossible de démarrer l’API:", error);
    process.exitCode = 1;
  });
