import { createHash, randomBytes } from "node:crypto";

const pending = new Map();
const TTL = 10 * 60 * 1000;

export function pkcePair() {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function newState(data) {
  const state = randomBytes(24).toString("base64url");
  for (const [k, v] of pending) if (v.exp < Date.now()) pending.delete(k);
  pending.set(state, { ...data, exp: Date.now() + TTL });
  return state;
}

/** Ein State ist nur einmal gültig. */
export function takeState(state) {
  const v = pending.get(state);
  pending.delete(state);
  return v && v.exp > Date.now() ? v : null;
}

async function readJson(res, what) {
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
  if (!res.ok) {
    const msg = body.error_description || body.error?.message || body.message || body.detail ||
      (typeof body.error === "string" ? body.error : "") || body.raw || res.statusText;
    throw new Error(`${what}: ${res.status} ${String(msg).slice(0, 300)}`);
  }
  return body;
}

export async function postForm(url, params, headers = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...headers },
    body: new URLSearchParams(params)
  });
  return readJson(res, new URL(url).host);
}

export async function api(url, { token, method = "GET", json, headers = {}, body, raw, duplex } = {}) {
  const h = { Accept: "application/json", ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (json !== undefined) { h["Content-Type"] = "application/json"; body = JSON.stringify(json); }
  const res = await fetch(url, { method, headers: h, body, ...(duplex ? { duplex } : {}) });
  if (raw) {
    if (!res.ok) await readJson(res, new URL(url).host);
    return res;
  }
  return readJson(res, new URL(url).host);
}

export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** Wartet, bis check() einen Wert liefert, höchstens timeoutMs. */
export async function poll(check, { every = 3000, timeoutMs = 300000 } = {}) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await sleep(every);
  }
  throw new Error("Zeitüberschreitung beim Warten auf die Plattform");
}
