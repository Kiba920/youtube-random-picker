import { Pool } from "pg";

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL doit être défini dans server/.env pour PostgreSQL.",
  );
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.DB_POOL_SIZE ?? 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

const schema = `
  CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    thumbnail TEXT NOT NULL DEFAULT '',
    uploads_id TEXT NOT NULL,
    video_count INTEGER NOT NULL DEFAULT 0,
    synced_at TIMESTAMPTZ
  );

  CREATE TABLE IF NOT EXISTS videos (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    thumbnail TEXT NOT NULL DEFAULT '',
    published_at TIMESTAMPTZ NOT NULL,
    duration_seconds INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'unwatched'
      CHECK (status IN ('unwatched', 'watched', 'ignored'))
  );

  CREATE TABLE IF NOT EXISTS channel_videos (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    PRIMARY KEY (channel_id, video_id)
  );

  CREATE TABLE IF NOT EXISTS draws (
    id BIGSERIAL PRIMARY KEY,
    video_id TEXT NOT NULL REFERENCES videos(id),
    channel_id TEXT,
    drawn_at TIMESTAMPTZ NOT NULL
  );

  CREATE INDEX IF NOT EXISTS channel_videos_video_id_idx ON channel_videos(video_id);

  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE,
    display_name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    google_sub TEXT UNIQUE,
    CONSTRAINT users_google_identity CHECK (id = 0 OR
      (email IS NOT NULL AND google_sub IS NOT NULL))
  );
  ALTER TABLE users ADD COLUMN IF NOT EXISTS youtube_auto_connect BOOLEAN NOT NULL DEFAULT true;
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE CHECK (user_id > 0),
    expires_at TIMESTAMPTZ NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
  ALTER TABLE sessions ADD COLUMN IF NOT EXISTS youtube_state TEXT UNIQUE,
    ADD COLUMN IF NOT EXISTS youtube_verifier TEXT,
    ADD COLUMN IF NOT EXISTS youtube_until TIMESTAMPTZ;

  -- Retire password credentials once. Existing Google-only sessions survive.
  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'users'::regclass
               AND attname = 'password_hash' AND NOT attisdropped) THEN
      ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT UNIQUE;
      DELETE FROM sessions s USING users u
        WHERE s.user_id = u.id AND (u.password_hash IS NOT NULL OR u.google_sub IS NULL);
      ALTER TABLE users DROP COLUMN password_hash;
      -- Keep older unlinked libraries intact, but require Google on all new profiles.
      ALTER TABLE users ADD CONSTRAINT users_google_identity
        CHECK (id = 0 OR (email IS NOT NULL AND google_sub IS NOT NULL)) NOT VALID;
      IF NOT EXISTS (SELECT 1 FROM users WHERE id <> 0 AND google_sub IS NULL) THEN
        ALTER TABLE users VALIDATE CONSTRAINT users_google_identity;
      END IF;
    END IF;
  END $$;
  CREATE TABLE IF NOT EXISTS user_channels (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, channel_id)
  );
  ALTER TABLE user_channels ADD COLUMN IF NOT EXISTS manual BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS subscribed BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS draw_enabled BOOLEAN NOT NULL DEFAULT true;
  CREATE TABLE IF NOT EXISTS clashes (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    channels JSONB NOT NULL CHECK (jsonb_array_length(channels) >= 2),
    winners INTEGER[] NOT NULL DEFAULT '{}',
    finished_at TIMESTAMPTZ,
    published BOOLEAN NOT NULL DEFAULT false,
    CHECK (NOT published OR finished_at IS NOT NULL)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS clashes_active_idx ON clashes(user_id) WHERE finished_at IS NULL;
  CREATE INDEX IF NOT EXISTS clashes_profile_idx ON clashes(user_id, finished_at DESC);
  CREATE TABLE IF NOT EXISTS youtube_connections (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    refresh_token TEXT NOT NULL,
    synced_at TIMESTAMPTZ
  );
  CREATE TABLE IF NOT EXISTS user_video_status (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('unwatched', 'watched', 'ignored')),
    PRIMARY KEY (user_id, video_id)
  );
  ALTER TABLE user_video_status ADD COLUMN IF NOT EXISTS rating SMALLINT
    CHECK (rating BETWEEN 0 AND 10);
  CREATE INDEX IF NOT EXISTS video_ratings_idx ON user_video_status (video_id)
    INCLUDE (rating) WHERE rating IS NOT NULL;

  -- The reserved owner cannot log in. Its creation marks the one-time snapshot
  -- of the single-user library, even after an administrator transfers it.
  ALTER TABLE draws ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE CASCADE;
  DO $$
  BEGIN
    INSERT INTO users (id, display_name) VALUES (0, 'Bibliothèque locale')
      ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO user_channels (user_id, channel_id) SELECT 0, id FROM channels;
      INSERT INTO user_video_status (user_id, video_id, status)
        SELECT 0, id, status FROM videos WHERE status <> 'unwatched';
      UPDATE draws SET user_id = 0 WHERE user_id IS NULL;
    END IF;
  END $$;
  ALTER TABLE draws ALTER COLUMN user_id SET NOT NULL;
  CREATE INDEX IF NOT EXISTS draws_user_idx ON draws(user_id, id DESC);
  CREATE INDEX IF NOT EXISTS draws_user_video_idx ON draws(user_id, video_id, drawn_at DESC);
`;

export async function initializeDatabase(): Promise<void> {
  await pool.query(schema);
}

export async function assignLibrary(email: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      "SELECT id FROM users WHERE email = $1 AND google_sub IS NOT NULL FOR UPDATE",
      [email.trim().toLowerCase()],
    );
    const id = result.rows[0]?.id;
    if (!id)
      throw new Error(
        "Compte introuvable. Connectez-vous d’abord avec Google.",
      );
    await client.query("SELECT id FROM users WHERE id = 0 FOR UPDATE");
    const channels = await client.query(
      `WITH previous AS (DELETE FROM user_channels WHERE user_id = 0 RETURNING channel_id)
       INSERT INTO user_channels (user_id, channel_id) SELECT $1, channel_id FROM previous
       ON CONFLICT (user_id, channel_id) DO UPDATE SET manual = true`,
      [id],
    );
    const statuses = await client.query(
      `WITH previous AS (DELETE FROM user_video_status WHERE user_id = 0 RETURNING video_id, status, rating)
       INSERT INTO user_video_status (user_id, video_id, status, rating)
       SELECT $1, video_id, status, rating FROM previous ON CONFLICT DO NOTHING`,
      [id],
    );
    const draws = await client.query(
      "UPDATE draws SET user_id = $1 WHERE user_id = 0",
      [id],
    );
    await client.query("COMMIT");
    console.log(
      `${channels.rowCount} chaînes, ${statuses.rowCount} statuts et ${draws.rowCount} tirages ajoutés.`,
    );
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
