import { test } from "node:test";
import assert from "node:assert/strict";
import { OAuth2Client } from "google-auth-library";
import type { Request, Response } from "express";
import { googleConfig, verifyGoogle } from "./google.js";

test("Google login requires configuration, a verified ID token and a matching browser nonce", async (t) => {
  const req = { headers: {}, body: { credential: "test-token" } } as Request;
  const res = {
    cookie(name: string, value: string) {
      req.headers.cookie = name + "=" + value;
    },
    json(value: unknown) {
      return value;
    },
  } as unknown as Response;

  delete process.env.GOOGLE_CLIENT_ID;
  assert.deepEqual(googleConfig(req, res), { clientId: null });
  await assert.rejects(verifyGoogle(req), { status: 503 });
  process.env.GOOGLE_CLIENT_ID = "test.apps.googleusercontent.com";
  await assert.rejects(verifyGoogle(req), { status: 403 });
  const config = googleConfig(req, res) as unknown as { nonce: string };
  const claims = {
    sub: "123",
    name: "Alex",
    email: "Alex@Example.com",
    email_verified: true,
    iss: "https://accounts.google.com",
    nonce: config.nonce,
  };
  const verify = t.mock.method(
    OAuth2Client.prototype,
    "verifyIdToken",
    async () => ({
      getPayload: () => claims,
    }),
  );
  assert.deepEqual(await verifyGoogle(req), {
    sub: "123",
    name: "Alex",
    email: "alex@example.com",
  });
  assert.deepEqual(verify.mock.calls[0].arguments[0], {
    idToken: "test-token",
    audience: process.env.GOOGLE_CLIENT_ID,
  });
  claims.email_verified = false;
  await assert.rejects(verifyGoogle(req), { status: 403 });
  claims.email_verified = true;
  claims.nonce = "different";
  await assert.rejects(verifyGoogle(req), { status: 403 });
  claims.nonce = config.nonce;
  verify.mock.mockImplementation(async () => {
    throw new Error("Untrusted ID token");
  });
  await assert.rejects(verifyGoogle(req), { status: 403 });
});
