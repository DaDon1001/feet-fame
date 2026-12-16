import { createReadStream } from "node:fs";
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { join, extname } from "node:path";
import { randomBytes } from "node:crypto";
import { collectAccount } from "./stats.js";

export const MEDIA_TYPES = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm"
};
const MEDIA_TTL = 30 * 60 * 1000;

export function createService({ cfg, store, platforms }) {
  const uploadDir = join(cfg.dataDir, "uploads");
  const media = new Map(); // zufälliger Name -> { path, type, exp }

  const configured = (id) => !!platforms[id]?.configured(cfg);

  /** Gültige Zugangsdaten für ein Konto; erneuert abgelaufene Tokens. */
  async function getContext(id) {
    const acc = store.account(id);
    if (!acc) throw new Error("Kanal nicht verbunden");
    let tokens = acc.tokens;
    if (tokens.expires_at && tokens.expires_at - 60000 < Date.now()) {
      if (!platforms[id].refresh || !tokens.refresh_token) throw new Error("Zugang abgelaufen, bitte Kanal neu verbinden");
      tokens = await platforms[id].refresh({ cfg, tokens });
      await store.setTokens(id, tokens);
    }
    return { cfg, tokens, token: tokens.access_token, meta: acc.meta, handle: acc.handle };
  }

  const collecting = new Set();
  async function collect(id) {
    if (collecting.has(id) || !store.account(id)) return;
    collecting.add(id);
    try {
      const ctx = await getContext(id);
      await collectAccount({ id, platform: platforms[id], ctx, store, tz: cfg.statsTz });
    } catch (e) {
      console.error(`[collect ${id}] ${e.message}`);
    } finally {
      collecting.delete(id);
    }
  }
  const collectAll = () => Promise.all(store.connectedIds().filter((id) => platforms[id]).map(collect));

  let timer;
  function startScheduler() {
    collectAll();
    timer = setInterval(collectAll, cfg.collectEveryMs);
    timer.unref?.();
  }

  /** Legt eine Datei kurz unter einer zufälligen öffentlichen Adresse ab (Instagram und Facebook laden von dort). */
  function registerMedia(path, ext) {
    const name = randomBytes(24).toString("hex") + ext;
    media.set(name, { path, type: MEDIA_TYPES[ext], exp: Date.now() + MEDIA_TTL });
    return { name, url: `${cfg.publicUrl}/media/${name}` };
  }
  function openMedia(name) {
    const m = media.get(name);
    if (!m || m.exp < Date.now()) return null;
    return m;
  }

  async function publish({ platformIds, caption, file }) {
    if (!platformIds.length) throw httpError(400, "Kein Kanal ausgewählt");
    if (!caption.trim() && !file) throw httpError(400, "Text oder Datei fehlt");
    for (const id of platformIds) {
      if (!platforms[id] || !store.account(id)) throw httpError(400, `Kanal nicht verbunden: ${id}`);
      if (caption.length > platforms[id].limit) throw httpError(400, `Text zu lang für ${platforms[id].name} (${caption.length}/${platforms[id].limit})`);
    }
    let pub = null;
    if (file) pub = registerMedia(file.path, file.ext);
    const post = file ? { caption, file: { ...file, kind: file.mime.startsWith("video/") ? "video" : "image", publicUrl: pub.url } } : { caption, file: null };
    try {
      const settled = await Promise.allSettled(platformIds.map(async (id) => {
        const ctx = await getContext(id);
        return platforms[id].publish(ctx, post);
      }));
      return settled.map((s, i) => s.status === "fulfilled"
        ? { platform: platformIds[i], ok: true, ...(s.value || {}) }
        : { platform: platformIds[i], ok: false, error: String(s.reason?.message || s.reason).slice(0, 300) });
    } finally {
      if (pub) media.delete(pub.name);
      if (file) await unlink(file.path).catch(() => {});
    }
  }

  /** Räumt liegengebliebene Uploads auf (z. B. nach einem Absturz). */
  async function cleanUploads() {
    await mkdir(uploadDir, { recursive: true, mode: 0o700 });
    for (const f of await readdir(uploadDir)) {
      const p = join(uploadDir, f);
      const s = await stat(p).catch(() => null);
      if (s && Date.now() - s.mtimeMs > 3600 * 1000) await unlink(p).catch(() => {});
    }
  }

  return { uploadDir, configured, getContext, collect, collectAll, startScheduler, publish, openMedia, cleanUploads, stop: () => clearInterval(timer) };
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

export function streamFile(path) { return createReadStream(path); }
export { extname };
