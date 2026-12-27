import "dotenv/config";
import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { initializeDatabase, pool } from "./database.js";

const sqlitePath = resolve(
  process.env.SQLITE_PATH ?? process.env.DB_PATH ?? "./data/picker.sqlite",
);

async function migrate() {
  if (!existsSync(sqlitePath)) {
    throw new Error(`Base SQLite introuvable : ${sqlitePath}`);
  }

  await initializeDatabase();
  const sqlite = new Database(sqlitePath, {
    readonly: true,
    fileMustExist: true,
  });
  const channels = sqlite
    .prepare("SELECT * FROM channels ORDER BY id")
    .all() as any[];
  const videos = sqlite
    .prepare("SELECT * FROM videos ORDER BY id")
    .all() as any[];
  const channelVideos = sqlite
    .prepare("SELECT * FROM channel_videos ORDER BY channel_id, video_id")
    .all() as any[];
  const draws = sqlite
    .prepare("SELECT * FROM draws ORDER BY id")
    .all() as any[];

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(
      "SELECT 1 FROM channels UNION ALL SELECT 1 FROM videos LIMIT 1",
    );
    if (existing.rowCount)
      throw new Error("La bibliothèque PostgreSQL doit être vide.");

    for (const channel of channels) {
      await client.query(
        `INSERT INTO channels (id, title, thumbnail, uploads_id, video_count, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          channel.id,
          channel.title,
          channel.thumbnail,
          channel.uploads_id,
          channel.video_count,
          channel.synced_at,
        ],
      );
    }

    for (const video of videos) {
      await client.query(
        `INSERT INTO videos (id, title, description, thumbnail, published_at, duration_seconds, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          video.id,
          video.title,
          video.description,
          video.thumbnail,
          video.published_at,
          video.duration_seconds,
          video.status,
        ],
      );
    }

    await client.query(
      "INSERT INTO user_channels (user_id, channel_id) SELECT 0, id FROM channels",
    );
    await client.query(
      "INSERT INTO user_video_status (user_id, video_id, status) SELECT 0, id, status FROM videos WHERE status <> 'unwatched'",
    );

    for (const link of channelVideos) {
      await client.query(
        "INSERT INTO channel_videos (channel_id, video_id) VALUES ($1, $2)",
        [link.channel_id, link.video_id],
      );
    }

    for (const draw of draws) {
      await client.query(
        "INSERT INTO draws (id, video_id, channel_id, drawn_at, user_id) VALUES ($1, $2, $3, $4, 0)",
        [draw.id, draw.video_id, draw.channel_id, draw.drawn_at],
      );
    }

    await client.query(`
      SELECT setval(
        pg_get_serial_sequence('draws', 'id'),
        COALESCE((SELECT MAX(id) FROM draws), 1),
        EXISTS(SELECT 1 FROM draws)
      )
    `);
    await client.query("COMMIT");

    console.log(
      `Migration terminée : ${channels.length} chaînes, ${videos.length} vidéos, ${channelVideos.length} liens et ${draws.length} tirages copiés.`,
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    sqlite.close();
    await pool.end();
  }
}

await migrate();
