import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { clientOrigin } from "./config.js";
import { pool } from "./database.js";
import {
  type ChannelInfo,
  type SyncSource,
  YouTubeApiError,
  saveChannels,
  syncChannel,
  youtube,
} from "./youtube.js";
import {
  accessToken,
  AuthorizationExpired,
  configured,
  connect,
  finishAuthorization,
} from "./youtube-oauth.js";

export const subscriptions = Router();
type Progress = {
  phase: "subscriptions" | "videos" | "done" | "error";
  total: number;
  completed: number;
  importedVideos: number;
  failed: number;
  message: string;
  diagnostic?: { operation: string; status: number; reason?: string };
};
const jobs = new Map<number, Progress>();
const pageSchema = z.object({
  items: z.array(
    z.object({
      snippet: z.object({
        resourceId: z.object({ channelId: z.string().min(1) }),
      }),
    }),
  ),
  nextPageToken: z.string().optional(),
  pageInfo: z.object({ totalResults: z.number().int().nonnegative() }),
});

async function subscriptionIds(token: string) {
  const ids = new Set<string>();
  const pages = new Set<string>();
  let expected = 0,
    pageToken = "";
  do {
    if (pages.has(pageToken)) throw new Error("Pagination répétée");
    pages.add(pageToken);
    const page = pageSchema.parse(
      await youtube<unknown>(
        "subscriptions",
        {
          part: "snippet",
          mine: "true",
          maxResults: "50",
          ...(pageToken ? { pageToken } : {}),
        },
        token,
      ),
    );
    expected = Math.max(expected, page.pageInfo.totalResults);
    for (const item of page.items) ids.add(item.snippet.resourceId.channelId);
    pageToken = page.nextPageToken ?? "";
  } while (pageToken && ids.size < 1000);
  return {
    ids: [...ids],
    complete: !pageToken && ids.size === expected && ids.size < 1000,
  };
}

async function applySubscriptions(
  userId: number,
  grant: string,
  ids: string[],
  complete: boolean,
) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const current = await db.query(
      "SELECT 1 FROM youtube_connections WHERE user_id=$1 AND refresh_token=$2 FOR UPDATE",
      [userId, grant],
    );
    if (!current.rowCount) throw new Error("Autorisation modifiée");
    // Reactivate existing rows without changing manual additions or draw preferences.
    await db.query(
      `INSERT INTO user_channels (user_id,channel_id,manual,subscribed)
      SELECT $1,id,false,true FROM channels WHERE id=ANY($2::text[])
      ON CONFLICT (user_id,channel_id) DO UPDATE SET subscribed=true`,
      [userId, ids],
    );
    if (complete)
      await db.query(
        "UPDATE user_channels SET subscribed=false WHERE user_id=$1 AND subscribed AND NOT(channel_id=ANY($2::text[]))",
        [userId, ids],
      );
    const channels = await db.query<SyncSource>(
      `SELECT id,uploads_id,synced_at FROM channels WHERE id=ANY($1::text[]) AND (synced_at IS NULL OR synced_at < now()-interval '1 hour')
      ORDER BY synced_at NULLS FIRST, id`,
      [ids],
    );
    await db.query(
      "UPDATE youtube_connections SET synced_at=now() WHERE user_id=$1",
      [userId],
    );
    await db.query("COMMIT");
    return channels.rows;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

async function synchronize(userId: number, job: Progress) {
  const {
    rows: [connection],
  } = await pool.query(
    "SELECT refresh_token FROM youtube_connections WHERE user_id=$1",
    [userId],
  );
  if (!connection || jobs.get(userId) !== job) return;
  const grant = connection.refresh_token;
  try {
    const token = await accessToken(userId, grant);
    const { ids, complete } = await subscriptionIds(token);
    if (!complete)
      job.message =
        "YouTube a renvoyé une liste potentiellement incomplète. Les anciennes chaînes sont conservées.";
    const known = await pool.query<{ id: string }>(
      "SELECT id FROM channels WHERE id=ANY($1::text[])",
      [ids],
    );
    const available = new Set(known.rows.map((row) => row.id));
    const missing = ids.filter((id) => !available.has(id));
    for (let i = 0; i < missing.length; i += 50) {
      if (jobs.get(userId) !== job) return;
      const batch = await youtube<ChannelInfo>("channels", {
        part: "snippet,contentDetails",
        id: missing.slice(i, i + 50).join(","),
        maxResults: "50",
      });
      const fresh = (batch.items ?? []).filter(
        (channel) => channel.contentDetails?.relatedPlaylists?.uploads,
      );
      await saveChannels(fresh);
      for (const channel of fresh) available.add(channel.id);
    }
    if (jobs.get(userId) !== job) return;
    const channels = await applySubscriptions(userId, grant, ids, complete);
    job.phase = "videos";
    job.total = ids.length;
    job.failed = ids.length - available.size;
    job.completed = job.total - channels.length;
    let fatal: Error | undefined;
    const active = () => jobs.get(userId) === job && !fatal;
    await Promise.all(
      channels.map(async (channel) => {
        try {
          await syncChannel(channel, {
            active,
            onBatch: (count) => {
              if (jobs.get(userId) === job) job.importedVideos += count;
            },
          });
        } catch (error) {
          if (!active()) return;
          const { status, reason } = error as {
            status?: number;
            reason?: string;
          };
          // A private upload playlist should not stop other channels. Quota errors should.
          if (
            status !== 404 &&
            status !== 400 &&
            reason !== "playlistItemsNotAccessible"
          ) {
            fatal =
              error instanceof Error
                ? error
                : new Error("Échec de synchronisation.");
            return;
          }
          job.failed++;
        }
        job.completed++;
      }),
    );
    if (fatal) throw fatal;
  } catch (error) {
    if (
      error instanceof AuthorizationExpired ||
      (error instanceof YouTubeApiError &&
        error.operation === "subscriptions" &&
        error.status === 401)
    ) {
      await pool.query(
        "DELETE FROM youtube_connections WHERE user_id=$1 AND refresh_token=$2",
        [userId, grant],
      );
      throw new AuthorizationExpired();
    }
    throw error;
  }
}

function syncErrorMessage(error: unknown) {
  if (error instanceof AuthorizationExpired)
    return "L’accès à YouTube a expiré. Autorisez à nouveau l’import.";
  if (error instanceof YouTubeApiError) {
    const { operation, status, reason } = error;
    if (reason === "quotaExceeded" || reason === "dailyLimitExceeded")
      return "Le quota YouTube Data API du projet est atteint. Réessayez après son renouvellement.";
    if (status === 429 || reason === "rateLimitExceeded" || reason === "userRateLimitExceeded")
      return "YouTube limite temporairement le nombre de requêtes. Réessayez dans quelques instants.";
    if (reason === "API_KEY_IP_ADDRESS_BLOCKED")
      return "La clé YouTube Data API refuse l’adresse IP de sortie du serveur.";
    if (reason === "API_KEY_HTTP_REFERRER_BLOCKED")
      return "La restriction par référent HTTP de la clé YouTube Data API bloque les requêtes du serveur.";
    if (reason === "ipRefererBlocked")
      return "Les restrictions par adresse IP ou par référent HTTP de la clé YouTube Data API bloquent le serveur.";
    if (reason === "API_KEY_SERVICE_BLOCKED")
      return "Les restrictions de la clé API n’autorisent pas YouTube Data API.";
    if (reason === "SERVICE_DISABLED" || reason === "accessNotConfigured")
      return "YouTube Data API doit être activée dans le projet Google Cloud utilisé par TubePick.";
    if (status === 403)
      return operation === "subscriptions"
        ? "YouTube a refusé l’accès à vos abonnements. Vérifiez les autorisations du compte Google."
        : "YouTube a refusé l’accès aux chaînes ou aux vidéos. Vérifiez la configuration de la clé API.";
  }
  return "Synchronisation interrompue. Réessayez dans quelques instants.";
}

export function startSync(userId: number) {
  if (!configured()) return;
  const previous = jobs.get(userId);
  if (previous && ["subscriptions", "videos"].includes(previous.phase)) return;
  const job: Progress = {
    phase: "subscriptions",
    completed: 0,
    importedVideos: 0,
    total: 0,
    failed: 0,
    message: "",
  };
  jobs.set(userId, job);
  void synchronize(userId, job)
    .then(() => {
      job.phase = "done";
    })
    .catch((error) => {
      job.phase = "error";
      job.message = syncErrorMessage(error);
      if (error instanceof YouTubeApiError) {
        const { operation, status, reason } = error;
        job.diagnostic = { operation, status, reason };
        console.warn("Échec de la synchronisation YouTube", job.diagnostic);
      }
    })
    .finally(() => {
      setTimeout(() => {
        if (jobs.get(userId) === job) jobs.delete(userId);
      }, 3600000).unref();
    });
}

export async function youtubeCallback(req: Request, res: Response) {
  const result = await finishAuthorization(req, res).catch(() => "error");
  if (typeof result === "number") {
    jobs.delete(result);
    startSync(result);
  }
  res.set("Referrer-Policy", "no-referrer");
  res.redirect(
    clientOrigin + "/channels?youtube=" +
      (typeof result === "number" ? "connected" : result),
  );
}

subscriptions.post("/connect", connect);
subscriptions.get("/status", async (_req, res) => {
  const id = res.locals.user.id;
  const {
    rows: [state],
  } = await pool.query(
    `
   SELECT EXISTS (SELECT 1 FROM user_channels WHERE user_id=$1 AND subscribed) AS imported,
          y.user_id IS NOT NULL AS connected,y.synced_at
   FROM users u LEFT JOIN youtube_connections y ON u.id=y.user_id WHERE u.id=$1`,
    [id],
  );
  const job = jobs.get(id);
  res.json({
    configured: configured(),
    connected: state.connected,
    imported: state.imported,
    lastSync: state.synced_at,
    phase: "idle",
    ...(state.connected || job?.phase === "error" ? job : {}),
  });
});
subscriptions.post("/sync", async (_req, res) => {
  const id = res.locals.user.id;
  const connection = await pool.query(
    "SELECT 1 FROM youtube_connections WHERE user_id=$1",
    [id],
  );
  if (!configured() || !connection.rowCount)
    return res
      .status(409)
      .json({ error: "Autorisez d’abord l’import YouTube." });
  startSync(id);
  res.status(202).json({ ok: true });
});
subscriptions.delete("/connection", async (_req, res) => {
  const id = res.locals.user.id;
  await pool.query(
    `WITH opted_out AS (UPDATE users SET youtube_auto_connect=false WHERE id=$1 RETURNING id),
          removed AS (DELETE FROM youtube_connections USING opted_out WHERE user_id=opted_out.id)
   UPDATE user_channels SET subscribed=false FROM opted_out WHERE user_id=opted_out.id AND subscribed`,
    [id],
  );
  jobs.delete(id);
  res.sendStatus(204);
});
