import { Router } from "express";
import { z } from "zod";
import { pool } from "./database.js";

export const clashes = Router();
const id = z.coerce.number().int().positive().max(2147483647);
const choice = z.object({
  duel: z.number().int().nonnegative(),
  winner: z.number().int().nonnegative(),
});
const fields = 'id, channels, winners, published, finished_at AS "finishedAt"';
// Snapshot the current subscriptions and shuffle them once per tournament.
const draw = `
  SELECT jsonb_agg(jsonb_build_object(
    'id', c.id, 'title', c.title, 'thumbnail', c.thumbnail
  ) ORDER BY random()) AS channels
  FROM channels c JOIN user_channels uc ON c.id = uc.channel_id
  WHERE uc.user_id = $1 AND uc.subscribed
  HAVING count(*) >= 2`;
const tooFew = { error: "Il faut au moins deux abonnements YouTube." };
const summary = `
  c.id, c.finished_at AS "finishedAt", c.published,
  jsonb_array_length(c.channels) AS size,
  c.channels -> c.winners[cardinality(c.winners)] AS champion`;

clashes.get("/current", async (_req, res) => {
  const result = await pool.query(
    `SELECT ${fields} FROM clashes WHERE user_id = $1 AND finished_at IS NULL`,
    [res.locals.user.id],
  );
  res.json(result.rows[0] ?? null);
});

clashes.post("/", async (_req, res) => {
  const result = await pool.query(
    `INSERT INTO clashes (user_id, channels)
     SELECT $1, channels FROM (${draw}) entrants
     ON CONFLICT DO NOTHING RETURNING ${fields}`,
    [res.locals.user.id],
  );
  if (result.rowCount) return res.status(201).json(result.rows[0]);
  const active = await pool.query(
    "SELECT 1 FROM clashes WHERE user_id = $1 AND finished_at IS NULL",
    [res.locals.user.id],
  );
  if (active.rowCount)
    return res.status(409).json({ error: "Un Clash est déjà en cours." });
  res.status(400).json(tooFew);
});

clashes.post("/:id/restart", async (req, res) => {
  const { duel } = choice.pick({ duel: true }).parse(req.body);
  const params = [res.locals.user.id, id.parse(req.params.id), duel];
  // Only replace the confirmed duel, and only if a new draw is possible.
  const result = await pool.query(
    `WITH previous AS (
       DELETE FROM clashes c USING (${draw}) entrants
       WHERE c.user_id = $1 AND c.id = $2 AND c.finished_at IS NULL
         AND cardinality(c.winners) = $3
       RETURNING entrants.channels
     )
     INSERT INTO clashes (user_id, channels)
     SELECT $1, channels FROM previous RETURNING ${fields}`,
    params,
  );
  if (result.rowCount) return res.status(201).json(result.rows[0]);
  const current = await pool.query(
    `SELECT 1 FROM clashes WHERE user_id = $1 AND id = $2
       AND finished_at IS NULL AND cardinality(winners) = $3`,
    params,
  );
  if (current.rowCount) return res.status(400).json(tooFew);
  res.status(409).json({ error: "Ce duel n’est plus en cours." });
});

clashes.post("/:id/choices", async (req, res) => {
  const clashId = id.parse(req.params.id);
  const user = res.locals.user.id;
  const { duel, winner } = choice.parse(req.body);
  const {
    rows: [game],
  } = await pool.query<{ size: number; winners: number[] }>(
    `SELECT jsonb_array_length(channels) AS size, winners FROM clashes
     WHERE id = $1 AND user_id = $2 AND finished_at IS NULL`,
    [clashId, user],
  );
  const stale = () =>
    res.status(409).json({ error: "Ce duel n’est plus en cours." });
  if (!game || game.winners.length !== duel) return stale();

  // A queue of shuffled entrants followed by winners forms a complete binary tree.
  // Duel i consumes slots 2i and 2i+1, then appends its winner at size+i.
  const slot = (i: number) => (i < game.size ? i : game.winners[i - game.size]);
  if (winner !== slot(2 * duel) && winner !== slot(2 * duel + 1))
    return res
      .status(400)
      .json({ error: "Cette chaîne ne participe pas au duel." });

  const result = await pool.query(
    `UPDATE clashes SET winners = array_append(winners, $3),
       finished_at = CASE WHEN $4::integer = $5 THEN now() END
     WHERE id = $1 AND user_id = $2 AND finished_at IS NULL
       AND cardinality(winners) = $4
     RETURNING finished_at AS "finishedAt"`,
    [clashId, user, winner, duel, game.size - 2],
  );
  if (!result.rowCount) return stale();
  res.json(result.rows[0]);
});

clashes.delete("/:id", async (req, res) => {
  const result = await pool.query(
    "DELETE FROM clashes WHERE id = $1 AND user_id = $2 AND finished_at IS NULL",
    [id.parse(req.params.id), res.locals.user.id],
  );
  if (!result.rowCount)
    return res.status(409).json({ error: "Ce Clash n’est plus en cours." });
  res.sendStatus(204);
});

clashes.patch("/:id", async (req, res) => {
  const { published } = z.object({ published: z.boolean() }).parse(req.body);
  const result = await pool.query(
    `UPDATE clashes SET published = $3
     WHERE id = $1 AND user_id = $2 AND finished_at IS NOT NULL RETURNING published`,
    [id.parse(req.params.id), res.locals.user.id, published],
  );
  if (!result.rowCount)
    return res.status(404).json({ error: "Clash introuvable." });
  res.json(result.rows[0]);
});

clashes.get("/community", async (_req, res) => {
  const result = await pool.query(
    `SELECT * FROM (
       SELECT DISTINCT ON (c.user_id) c.user_id AS "userId", u.display_name AS "displayName", ${summary}
       FROM clashes c JOIN users u ON u.id = c.user_id
       WHERE c.published AND c.user_id <> $1
       ORDER BY c.user_id, c.finished_at DESC
     ) latest ORDER BY "finishedAt" DESC`,
    [res.locals.user.id],
  );
  res.json(result.rows);
});

clashes.get("/mine", async (_req, res) => {
  const result = await pool.query(
    `SELECT ${summary} FROM clashes c WHERE c.user_id = $1 AND c.finished_at IS NOT NULL
     ORDER BY c.finished_at DESC`,
    [res.locals.user.id],
  );
  res.json(result.rows);
});

clashes.get("/profiles/:id", async (req, res) => {
  const result = await pool.query(
    `SELECT u.display_name AS "displayName", ${summary}
     FROM clashes c JOIN users u ON u.id = c.user_id
     WHERE c.user_id = $1 AND c.published ORDER BY c.finished_at DESC`,
    [id.parse(req.params.id)],
  );
  if (!result.rowCount)
    return res.status(404).json({ error: "Aucun Clash partagé." });
  res.json(result.rows);
});

clashes.get("/:id", async (req, res) => {
  const result = await pool.query(
    `SELECT ${fields} FROM clashes WHERE id = $1 AND (user_id = $2 OR published)`,
    [id.parse(req.params.id), res.locals.user.id],
  );
  if (!result.rowCount)
    return res.status(404).json({ error: "Clash introuvable." });
  res.json(result.rows[0]);
});
