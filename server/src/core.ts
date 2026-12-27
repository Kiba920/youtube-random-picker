export type VideoStatus = "unwatched" | "watched" | "ignored";
export const parseDuration = (value: string): number => {
  const m = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  return m
    ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
    : 0;
};
export function normalizeChannelInput(input: string): {
  type: "id" | "handle";
  value: string;
} {
  const raw = input.trim();
  const url = raw.match(
    /(?:youtube\.com\/(?:channel\/|@|c\/|user\/))([^/?#]+)/i,
  );
  const value = url?.[1] ?? raw.replace(/^@/, "");
  if (/^UC[a-zA-Z0-9_-]{22}$/.test(value)) return { type: "id", value };
  if (/^[\w.-]{2,100}$/.test(value)) return { type: "handle", value };
  throw new Error("URL ou identifiant de chaîne YouTube invalide.");
}
export const chooseRandom = <T>(
  items: T[],
  random = Math.random,
): T | undefined =>
  items.length ? items[Math.floor(random() * items.length)] : undefined;
