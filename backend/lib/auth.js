import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const b64 = (buf) => Buffer.from(buf).toString("base64url");

export function makeSession(key, ttlMs, now = Date.now()) {
  const payload = String(now + ttlMs);
  return payload + "." + b64(createHmac("sha256", key).update(payload).digest());
}

export function verifySession(key, value, now = Date.now()) {
  if (typeof value !== "string") return false;
  const [payload, sig] = value.split(".");
  if (!payload || !sig || !/^\d+$/.test(payload)) return false;
  const good = b64(createHmac("sha256", key).update(payload).digest());
  const a = Buffer.from(sig), b = Buffer.from(good);
  return a.length === b.length && timingSafeEqual(a, b) && Number(payload) > now;
}

export function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function checkPassword(given, expected) {
  const h = (s) => createHash("sha256").update(String(s)).digest();
  return timingSafeEqual(h(given), h(expected));
}

/** Einfache Begrenzung: höchstens `max` Versuche pro Schlüssel im Zeitfenster. */
export class RateLimiter {
  constructor(max, windowMs) { this.max = max; this.windowMs = windowMs; this.hits = new Map(); }
  allow(key, now = Date.now()) {
    const list = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) { this.hits.set(key, list); return false; }
    list.push(now); this.hits.set(key, list); return true;
  }
}
