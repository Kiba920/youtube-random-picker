import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import type { Request, Response } from "express";
import { z } from "zod";
import { apiOrigin, secureCookies } from "./config.js";
import { pool } from "./database.js";

const scope = "https://www.googleapis.com/auth/youtube.readonly";
const cookie = {
  path: "/api/youtube/callback",
  httpOnly: true,
  secure: secureCookies,
  sameSite: "lax",
} as const;

export function configured() {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.YOUTUBE_API_KEY,
  );
}

function oauth() {
  return new OAuth2Client(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    apiOrigin + cookie.path,
  );
}

// Separate the token encryption key from the OAuth credential and bind each grant to its owner.
function key() {
  return Buffer.from(
    hkdfSync(
      "sha256",
      process.env.GOOGLE_CLIENT_SECRET!,
      process.env.GOOGLE_CLIENT_ID!,
      "TubePick YouTube refresh v1",
      32,
    ),
  );
}
function encrypt(userId: number, token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(String(userId)));
  const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}
function decrypt(userId: number, encrypted: string) {
  const data = Buffer.from(encrypted, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key(), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(String(userId)));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([
    cipher.update(data.subarray(28)),
    cipher.final(),
  ]).toString("utf8");
}

export class AuthorizationExpired extends Error {}
export async function accessToken(userId: number, encrypted: string) {
  const client = oauth();
  try {
    client.setCredentials({ refresh_token: decrypt(userId, encrypted) });
  } catch {
    throw new AuthorizationExpired();
  }
  try {
    const { token } = await client.getAccessToken();
    if (!token) throw new AuthorizationExpired();
    return token;
  } catch (error) {
    if (
      (error as { response?: { data?: { error?: string } } }).response?.data
        ?.error === "invalid_grant"
    )
      throw new AuthorizationExpired();
    throw error;
  }
}

function stateHash(state: string, secret: string) {
  return createHash("sha256")
    .update(state + "." + secret)
    .digest("hex");
}

export async function connect(req: Request, res: Response) {
  const { automatic } = z
    .object({ automatic: z.boolean().optional() })
    .parse(req.body ?? {});
  if (!configured()) {
    if (automatic) return res.sendStatus(204);
    return res
      .status(503)
      .json({ error: "L’import YouTube n’est pas configuré." });
  }
  if (automatic) {
    const result = await pool.query(
      `SELECT 1 FROM users WHERE id=$1 AND youtube_auto_connect
       AND NOT EXISTS (SELECT 1 FROM youtube_connections WHERE user_id=$1)`,
      [res.locals.user.id],
    );
    if (!result.rowCount) return res.sendStatus(204);
  }
  const secret = randomBytes(32).toString("hex");
  const state = randomBytes(32).toString("hex");
  const client = oauth();
  const { codeVerifier, codeChallenge } =
    await client.generateCodeVerifierAsync();
  await pool.query(
    `UPDATE sessions SET youtube_state=$2, youtube_verifier=$3, youtube_until=now()+interval '10 minutes'
    WHERE token_hash=$1`,
    [res.locals.sessionHash, stateHash(state, secret), codeVerifier],
  );
  res.cookie("picker_youtube", secret, { ...cookie, maxAge: 600000 });
  res.json({
    url: client.generateAuthUrl({
      state,
      access_type: "offline",
      prompt: "consent",
      scope: ["openid", scope],
      login_hint: res.locals.user.email,
      code_challenge_method: CodeChallengeMethod.S256,
      code_challenge: codeChallenge,
    }),
  });
}

// Google's cross-site redirect does not carry the Strict app cookie. Consume the
// challenge once, using the separate Lax cookie and the still-live original session.
export async function finishAuthorization(req: Request, res: Response) {
  const { state, code } = req.query;
  const secret = req.headers.cookie?.match(
    /(?:^|;\s*)picker_youtube=([a-f0-9]{64})(?:;|$)/,
  )?.[1];
  if (!configured() || typeof state !== "string" || !secret) return "expired";
  const {
    rows: [session],
  } = await pool.query(
    `WITH challenge AS (
     SELECT token_hash,youtube_verifier FROM sessions
     WHERE youtube_state=$1 AND youtube_until>now() AND expires_at>now() FOR UPDATE
   )
   UPDATE sessions s SET youtube_state=NULL,youtube_verifier=NULL,youtube_until=NULL
   FROM challenge c,users u WHERE s.token_hash=c.token_hash AND u.id=s.user_id
   RETURNING s.user_id,s.token_hash,c.youtube_verifier,u.google_sub`,
    [stateHash(state, secret)],
  );
  if (!session) return "expired";
  res.clearCookie("picker_youtube", cookie);
  const decline = async () => {
    await pool.query("UPDATE users SET youtube_auto_connect=false WHERE id=$1", [
      session.user_id,
    ]);
    return "denied";
  };
  if (req.query.error === "access_denied") return decline();
  if (typeof code !== "string") return "error";
  const client = oauth();
  const { tokens } = await client.getToken({
    code,
    codeVerifier: session.youtube_verifier,
  });
  if (!tokens.scope?.split(" ").includes(scope)) return decline();
  if (!tokens.id_token || !tokens.refresh_token) return "error";
  const ticket = await client.verifyIdToken({
    idToken: tokens.id_token,
    audience: process.env.GOOGLE_CLIENT_ID,
  });
  if (ticket.getPayload()?.sub !== session.google_sub) return "account";
  const result = await pool.query(
    `WITH authorized AS (
      UPDATE users u SET youtube_auto_connect=true FROM sessions s
      WHERE s.token_hash=$1 AND s.expires_at>now() AND u.id=s.user_id RETURNING u.id
    )
    INSERT INTO youtube_connections (user_id,refresh_token)
    SELECT id,$2 FROM authorized
    ON CONFLICT (user_id) DO UPDATE SET refresh_token=EXCLUDED.refresh_token,synced_at=NULL`,
    [session.token_hash, encrypt(session.user_id, tokens.refresh_token)],
  );
  return result.rowCount ? Number(session.user_id) : "expired";
}
