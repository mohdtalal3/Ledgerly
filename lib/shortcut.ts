import { timingSafeEqual, createHash } from "node:crypto";

export function authorized(header: string | null, token: string | undefined) {
  if (!token || token.length < 32 || !header?.startsWith("Bearer "))
    return false;
  const hash = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(hash(header.slice(7)), hash(token));
}

// A queued line is immutable across retries, including the original capture time.
export function parseLine(value: unknown, now = Date.now()) {
  if (typeof value !== "string" || value.length > 9000) return;
  const match =
    /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d))\|([^|\r\n]{1,40})\|([^|\r\n]+)$/.exec(
      value,
    );
  if (!match) return;
  const captured = Date.parse(match[1]);
  if (!Number.isFinite(captured) || captured > now + 300000) return;
  try {
    const text = decodeURIComponent(match[3]).trim();
    if (!text || text.length > 500) return;
    return {
      text,
      time: captured / 1000,
      id: createHash("sha256").update(value).digest("hex"),
    };
  } catch {
    return;
  }
}
