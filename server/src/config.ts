import "dotenv/config";

export const port = Number(process.env.PORT ?? 3000);
export const host = process.env.HOST ?? "127.0.0.1";

const origin = process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL;
const publicUrl = origin ? new URL(origin) : undefined;

if (publicUrl) {
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(
    publicUrl.hostname,
  );
  if (
    (publicUrl.protocol !== "https:" &&
      !(publicUrl.protocol === "http:" && loopback)) ||
    publicUrl.pathname !== "/" ||
    publicUrl.search ||
    publicUrl.hash ||
    publicUrl.username ||
    publicUrl.password
  ) {
    throw new Error("APP_ORIGIN doit être une origine HTTPS, ou HTTP en local.");
  }
}

export const appOrigin = publicUrl?.origin;
export const clientOrigin = appOrigin ?? "http://localhost:4200";
export const apiOrigin = appOrigin ?? `http://localhost:${port}`;
export const secureCookies = publicUrl
  ? publicUrl.protocol === "https:"
  : process.env.NODE_ENV === "production";
