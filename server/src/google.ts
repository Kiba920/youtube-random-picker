import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { secureCookies } from "./config.js";

const client = new OAuth2Client();
const cookieName = "picker_google";
const options = {
  path: "/api",
  httpOnly: true,
  sameSite: "strict",
  secure: secureCookies,
} as const;

function clientId() {
  const id = process.env.GOOGLE_CLIENT_ID?.trim();
  return id?.endsWith(".apps.googleusercontent.com") ? id : null;
}

function browserSecret(req: Request) {
  return req.headers.cookie?.match(
    /(?:^|;\s*)picker_google=([\w-]{43})(?:;|$)/,
  )?.[1];
}

function nonce(secret: string) {
  return createHash("sha256").update(secret).digest("base64url");
}

export function googleConfig(req: Request, res: Response) {
  const id = clientId();
  if (!id) return res.json({ clientId: null });
  const secret = browserSecret(req) ?? randomBytes(32).toString("base64url");
  res.cookie(cookieName, secret, { ...options, maxAge: 15 * 60_000 });
  return res.json({ clientId: id, nonce: nonce(secret) });
}

export function finishGoogle(res: Response) {
  res.clearCookie(cookieName, options);
}

export async function verifyGoogle(req: Request) {
  const audience = clientId();
  if (!audience)
    throw Object.assign(
      new Error("La connexion Google n’est pas configurée."),
      { status: 503 },
    );
  const secret = browserSecret(req);
  if (!secret)
    throw Object.assign(
      new Error("La demande Google a expiré. Actualisez la page."),
      { status: 403 },
    );
  const { credential } = z
    .object({ credential: z.string().min(1).max(8192) })
    .parse(req.body);
  const ticket = await client
    .verifyIdToken({ idToken: credential, audience })
    .catch(() => null);
  const claims = ticket?.getPayload();
  if (
    !claims ||
    claims.nonce !== nonce(secret) ||
    !["accounts.google.com", "https://accounts.google.com"].includes(
      claims.iss,
    ) ||
    !claims.sub ||
    !claims.email ||
    claims.email_verified !== true
  ) {
    throw Object.assign(
      new Error(
        "Identité Google non vérifiée. Actualisez la page et réessayez.",
      ),
      { status: 403 },
    );
  }
  const email = claims.email.trim().toLowerCase();
  return {
    sub: claims.sub,
    email,
    name: (claims.name?.trim() || email.split("@")[0]).slice(0, 50),
  };
}
