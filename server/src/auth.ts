import { createHash, randomBytes } from "node:crypto";
import {
  Router,
  type Request,
  type Response,
  type RequestHandler,
} from "express";
import { z } from "zod";
import { secureCookies } from "./config.js";
import { pool } from "./database.js";
import { startSync } from "./subscriptions.js";
import { finishGoogle, googleConfig, verifyGoogle } from "./google.js";

export const auth = Router();
const cookieName = "picker_session";
const lifetime = 7 * 24 * 60 * 60 * 1000;
const cookieOptions = {
  httpOnly: true,
  sameSite: "strict",
  secure: secureCookies,
  path: "/api",
} as const;
const displayName = z.string().trim().min(1).max(50);
const profileFields =
  'id, email, display_name AS "displayName", created_at AS "createdAt"';

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function sessionHash(req: Request) {
  const token = req.headers.cookie
    ?.split(/;\s*/)
    .find((part) => part.startsWith(cookieName + "="));
  return tokenHash(token?.slice(cookieName.length + 1) ?? "");
}

async function openSession(
  req: Request,
  res: Response,
  id: number,
  googleSub: string,
) {
  const token = randomBytes(32).toString("hex");
  await pool.query(
    "DELETE FROM sessions WHERE expires_at <= now() OR token_hash = $1",
    [sessionHash(req)],
  );
  const result = await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     SELECT $1, id, $2 FROM users WHERE id = $3 AND google_sub = $4 FOR UPDATE`,
    [tokenHash(token), new Date(Date.now() + lifetime), id, googleSub],
  );
  if (!result.rowCount)
    throw Object.assign(new Error("Veuillez vous reconnecter."), {
      status: 401,
    });
  res.cookie(cookieName, token, { ...cookieOptions, maxAge: lifetime });
}

const attempts = new Map<string, { count: number; until: number }>();
const limitAttempts: RequestHandler = (req, res, next) => {
  const now = Date.now();
  for (const [ip, entry] of attempts)
    if (entry.until <= now) attempts.delete(ip);
  const ip = req.ip ?? "";
  const entry = attempts.get(ip) ?? { count: 0, until: now + 60_000 };
  attempts.set(ip, entry);
  if (++entry.count > 15) {
    res
      .status(429)
      .json({ error: "Trop de tentatives. Réessayez dans une minute." });
    return;
  }
  next();
};

auth.get("/auth/google/config", googleConfig);

auth.post("/auth/google", limitAttempts, async (req, res) => {
  const identity = await verifyGoogle(req);
  // Only Google's stable subject identifies a returning user. Never grant
  // access to an existing library based on an email match alone.
  const find = () =>
    pool.query(`SELECT ${profileFields} FROM users WHERE google_sub = $1`, [
      identity.sub,
    ]);
  let user = (await find()).rows[0];
  if (!user) {
    const result = await pool.query(
      `INSERT INTO users (google_sub, email, display_name) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING RETURNING ${profileFields}`,
      [identity.sub, identity.email, identity.name],
    );
    user = result.rows[0] ?? (await find()).rows[0];
    if (!user)
      return res.status(409).json({
        error:
          "Cette adresse est déjà utilisée par un autre profil. Contactez l’administrateur de TubePick.",
      });
  }
  await openSession(req, res, user.id, identity.sub);
  finishGoogle(res);
  startSync(user.id);
  res.json(user);
});

auth.use(async (req, res, next) => {
  const {
    rows: [user],
  } = await pool.query(
    `SELECT ${profileFields} FROM users WHERE google_sub IS NOT NULL AND id = (
      SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > now()
    )`,
    [sessionHash(req)],
  );
  const expected = req.get("X-Picker-User");
  if (!user || (expected && expected !== String(user.id))) {
    return res.status(401).json({ error: "Veuillez vous reconnecter." });
  }
  res.locals.user = user;
  res.locals.sessionHash = sessionHash(req);
  next();
});

auth.get("/auth/me", (_req, res) => res.json(res.locals.user));

auth.post("/auth/logout", async (req, res) => {
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [
    sessionHash(req),
  ]);
  res.clearCookie(cookieName, cookieOptions).sendStatus(204);
});

auth.patch("/profile", async (req, res) => {
  const body = z.object({ displayName }).parse(req.body);
  const result = await pool.query(
    `UPDATE users SET display_name = $1 WHERE id = $2 RETURNING ${profileFields}`,
    [body.displayName, res.locals.user.id],
  );
  res.json(result.rows[0]);
});
