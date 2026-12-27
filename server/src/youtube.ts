import { pool } from "./database.js";
import { parseDuration } from "./core.js";

type YouTubeResponse<T> = {
  items?: T[];
  nextPageToken?: string;
};

type ChannelRow = {
  id: string;
  title: string;
  thumbnail: string;
  uploads_id: string;
  video_count: number;
  synced_at: string | null;
};

export type ChannelInfo = {
  id: string;
  snippet: {
    title: string;
    thumbnails?: { medium?: { url: string }; default?: { url: string } };
  };
  contentDetails: { relatedPlaylists: { uploads: string } };
};

export class YouTubeApiError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number,
    readonly reason: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

export async function saveChannels(channels: ChannelInfo[]) {
  const rows = channels.map(({ id, snippet, contentDetails }) => ({
    id,
    title: snippet.title,
    thumbnail:
      snippet.thumbnails?.medium?.url ?? snippet.thumbnails?.default?.url ?? "",
    uploads_id: contentDetails.relatedPlaylists.uploads,
  }));
  if (!rows.length) return;
  await pool.query(
    `INSERT INTO channels (id,title,thumbnail,uploads_id)
     SELECT DISTINCT ON (id) id,title,thumbnail,uploads_id
     FROM jsonb_to_recordset($1::jsonb) AS c(id text,title text,thumbnail text,uploads_id text)
     ORDER BY id
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       thumbnail = EXCLUDED.thumbnail,
       uploads_id = EXCLUDED.uploads_id`,
    [JSON.stringify(rows)],
  );
}

export type SyncSource = Pick<ChannelRow, "id" | "uploads_id" | "synced_at">;
type Observer = {
  active: () => boolean;
  onBatch: (count: number) => void;
};
const running = new Map<
  string,
  { result: Promise<number>; observers: Set<Observer> }
>();

// Each channel goes to the back of the queue after one page. Share the five
// slots across users and manual requests, including concurrent imports.
const waiting: Array<() => void> = [];
let freeSlots = 5;
async function withPageSlot<T>(work: () => Promise<T>): Promise<T> {
  if (freeSlots) freeSlots--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    // Let a failed request cancel its queued pages before starting another.
    if (next) setImmediate(next);
    else freeSlots++;
  }
}

export function syncChannel(
  source: string | SyncSource,
  observer: Observer = { active: () => true, onBatch: () => {} },
) {
  const channelId = typeof source === "string" ? source : source.id;
  const active = running.get(channelId);
  if (active) {
    active.observers.add(observer);
    return active.result;
  }
  const observers = new Set([observer]);
  const result = updateVideos(source, observers).finally(() =>
    running.delete(channelId),
  );
  running.set(channelId, { result, observers });
  return result;
}

export async function youtube<T>(
  path: string,
  params: Record<string, string>,
  accessToken?: string,
): Promise<YouTubeResponse<T>> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!accessToken && !key) {
    throw Object.assign(
      new Error(
        "Configurez YOUTUBE_API_KEY dans server/.env pour accéder à YouTube.",
      ),
      {
        status: 503,
      },
    );
  }

  const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  url.search = new URLSearchParams(params).toString();
  if (!accessToken && key) url.searchParams.set("key", key);
  const response = await fetch(url, {
    headers: accessToken ? { Authorization: "Bearer " + accessToken } : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as {
      error?: {
        message?: string;
        errors?: { reason?: string }[];
        details?: { reason?: string }[];
      };
    } | null;
    const apiReason = data?.error?.errors?.[0]?.reason;
    const detailReason = data?.error?.details?.find((detail) => detail.reason)
      ?.reason;
    const reason =
      apiReason && apiReason !== "forbidden" && apiReason !== "ipRefererBlocked"
        ? apiReason
        : (detailReason ?? apiReason);
    throw new YouTubeApiError(
      path,
      response.status,
      typeof reason === "string" && /^[A-Za-z0-9_]{1,80}$/.test(reason)
        ? reason
        : undefined,
      data?.error?.message ?? "Erreur YouTube Data API.",
    );
  }

  return (await response.json()) as YouTubeResponse<T>;
}

export async function channelById(
  channelId: string,
): Promise<ChannelRow | undefined> {
  const result = await pool.query<ChannelRow>(
    "SELECT * FROM channels WHERE id = $1",
    [channelId],
  );
  return result.rows[0];
}

type PlaylistEntry = {
  contentDetails?: { videoId?: string };
  snippet?: { resourceId?: { videoId?: string } };
};
type VideoInfo = {
  id: string;
  snippet: ChannelInfo["snippet"] & {
    description?: string;
    publishedAt: string;
  };
  status: { privacyStatus: string };
  contentDetails: { duration: string };
};

async function storeVideos(channelId: string, videos: VideoInfo[]) {
  const rows = videos
    .filter((video) => video.status?.privacyStatus === "public")
    .map(({ id, snippet, contentDetails }) => ({
      id,
      title: snippet.title,
      description: snippet.description ?? "",
      thumbnail:
        snippet.thumbnails?.medium?.url ??
        snippet.thumbnails?.default?.url ??
        "",
      published_at: snippet.publishedAt,
      duration_seconds: parseDuration(contentDetails.duration),
    }));
  if (!rows.length) return 0;
  // A single atomic statement publishes the page and marks this channel
  // incomplete until the final page. Only newly linked public videos count.
  const result = await pool.query<{ added: number }>(
    `
    WITH stored AS (
      INSERT INTO videos (id,title,description,thumbnail,published_at,duration_seconds)
      SELECT DISTINCT ON (id) id,title,description,thumbnail,published_at,duration_seconds
      FROM jsonb_to_recordset($2::jsonb) AS v(id text,title text,description text,thumbnail text,
        published_at timestamptz,duration_seconds int)
      ORDER BY id
      ON CONFLICT (id) DO UPDATE SET title=EXCLUDED.title,description=EXCLUDED.description,
        thumbnail=EXCLUDED.thumbnail,published_at=EXCLUDED.published_at,duration_seconds=EXCLUDED.duration_seconds
      RETURNING id
    ), linked AS (
      INSERT INTO channel_videos (channel_id,video_id)
      SELECT $1,id FROM stored ON CONFLICT DO NOTHING RETURNING 1
    )
    UPDATE channels SET video_count=video_count+batch.added, synced_at=NULL
    FROM (SELECT count(*)::int AS added FROM linked) batch
    WHERE channels.id=$1 RETURNING batch.added`,
    [channelId, JSON.stringify(rows)],
  );
  return result.rows[0].added;
}

async function importPage(
  channel: SyncSource,
  pageToken: string,
  observers: Set<Observer>,
) {
  const page = await youtube<PlaylistEntry>("playlistItems", {
    part: "contentDetails",
    fields: "nextPageToken,items(contentDetails/videoId)",
    playlistId: channel.uploads_id,
    maxResults: "50",
    ...(pageToken ? { pageToken } : {}),
  });
  const ids = [
    ...new Set(
      (page.items ?? [])
        .map(
          (item) =>
            item.contentDetails?.videoId ?? item.snippet?.resourceId?.videoId,
        )
        .filter((id): id is string => !!id),
    ),
  ];
  const known = await pool.query<{ video_id: string }>(
    "SELECT video_id FROM channel_videos WHERE channel_id=$1 AND video_id=ANY($2::text[])",
    [channel.id, ids],
  );
  const seen = new Set(known.rows.map((row) => row.video_id));
  // After interruption, walk past committed pages to find any remaining gaps.
  // Use the completion timestamp as it was at the start of this run.
  const end = channel.synced_at ? ids.findIndex((id) => seen.has(id)) : -1;
  const missing = (end < 0 ? ids : ids.slice(0, end)).filter(
    (id) => !seen.has(id),
  );
  if (missing.length) {
    const details = await youtube<VideoInfo>("videos", {
      part: "snippet,contentDetails,status",
      fields:
        "items(id,snippet(title,description,publishedAt,thumbnails(default/url,medium/url)),contentDetails/duration,status/privacyStatus)",
      id: missing.join(","),
    });
    const added = await storeVideos(channel.id, details.items ?? []);
    for (const observer of observers) observer.onBatch(added);
  }
  return end < 0 ? page.nextPageToken : undefined;
}

async function updateVideos(
  source: string | SyncSource,
  observers: Set<Observer>,
): Promise<number> {
  const channel =
    typeof source === "string" ? await channelById(source) : source;
  if (!channel)
    throw Object.assign(new Error("Chaîne introuvable."), { status: 404 });
  const tokens = new Set<string>();
  let pageToken = "";
  do {
    if (tokens.has(pageToken)) throw new Error("Pagination YouTube répétée.");
    tokens.add(pageToken);
    pageToken = await withPageSlot(async () => {
      if (![...observers].some((observer) => observer.active()))
        throw new Error("Import annulé.");
      return (await importPage(channel, pageToken, observers)) ?? "";
    });
  } while (pageToken);

  const result = await pool.query<{ video_count: number }>(
    `UPDATE channels SET video_count=(SELECT count(*) FROM channel_videos WHERE channel_id=$1),
      synced_at=now() WHERE id=$1 RETURNING video_count`,
    [channel.id],
  );
  return result.rows[0].video_count;
}
