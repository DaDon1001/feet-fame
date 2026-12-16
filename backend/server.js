import http from "node:http";
import { createWriteStream } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import Busboy from "busboy";
import { loadConfig } from "./lib/config.js";
import { Store } from "./lib/store.js";
import { makeSession, verifySession, parseCookies, checkPassword, RateLimiter } from "./lib/auth.js";
import { newState, takeState, pkcePair } from "./lib/oauth.js";
import { aggregate } from "./lib/stats.js";
import { createService, httpError, MEDIA_TYPES, streamFile } from "./lib/service.js";
import { PLATFORMS } from "./platforms/index.js";

const SESSION_TTL = 7 * 24 * 3600 * 1000;
const COOKIE = "ff_session";

export function createApp({ cfg, store, platforms = PLATFORMS }) {
  const service = createService({ cfg, store, platforms });
  const loginLimit = new RateLimiter(10, 15 * 60 * 1000);

  const send = (res, status, body, headers = {}) => {
    const isJson = typeof body === "object" && !Buffer.isBuffer(body);
    res.writeHead(status, {
      "Content-Type": isJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
      "Cache-Control": "no-store", ...headers
    });
    res.end(isJson ? JSON.stringify(body) : body);
  };
  const ip = (req) => (cfg.trustProxy && req.headers["x-forwarded-for"]?.split(",")[0].trim()) || req.socket.remoteAddress;
  const authed = (req) => verifySession(cfg.sessionKey, parseCookies(req.headers.cookie)[COOKIE]);
  const cookie = (value, maxAge) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${cfg.secure ? "; Secure" : ""}`;

  async function readJson(req) {
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > 10_000) throw httpError(413, "Anfrage zu groß"); chunks.push(c); }
    try { return JSON.parse(Buffer.concat(chunks).toString() || "{}"); } catch { throw httpError(400, "Ungültiges JSON"); }
  }

  function parsePost(req) {
    return new Promise((resolve, reject) => {
      let bb;
      try { bb = Busboy({ headers: req.headers, limits: { fileSize: cfg.maxUploadBytes, files: 1, fields: 20, fieldSize: 100_000 } }); }
      catch { return reject(httpError(400, "Erwartet multipart/form-data")); }
      const out = { caption: "", platformIds: [], file: null };
      let fileDone = Promise.resolve(), failure = null, tmpPath = null;
      bb.on("field", (name, v) => { if (name === "caption") out.caption = v; else if (name === "platforms") out.platformIds.push(v); });
      bb.on("file", (name, stream, info) => {
        if (name !== "media") return stream.resume();
        const ext = extname(info.filename || "").toLowerCase();
        if (!MEDIA_TYPES[ext] || !info.mimeType.startsWith(MEDIA_TYPES[ext].split("/")[0] + "/")) {
          failure = httpError(415, "Nur Bilder (jpg, png, gif, webp) und Videos (mp4, mov, webm) sind erlaubt");
          return stream.resume();
        }
        tmpPath = join(service.uploadDir, randomUUID() + ext);
        const ws = createWriteStream(tmpPath, { mode: 0o600 });
        stream.on("limit", () => { failure = httpError(413, `Datei zu groß (höchstens ${Math.round(cfg.maxUploadBytes / 1048576)} MB)`); });
        fileDone = new Promise((ok, no) => {
          ws.on("finish", () => { out.file = { path: tmpPath, ext, mime: MEDIA_TYPES[ext], size: ws.bytesWritten, name: info.filename }; ok(); });
          ws.on("error", no);
        });
        stream.pipe(ws);
      });
      bb.on("error", reject);
      bb.on("close", async () => {
        try { await fileDone; } catch (e) { failure = failure || e; }
        if (failure) { if (tmpPath) await unlink(tmpPath).catch(() => {}); return reject(failure); }
        resolve(out);
      });
      req.pipe(bb);
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url, cfg.publicUrl);
    const path = url.pathname;
    const method = req.method;

    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-Frame-Options", "DENY");

    // Öffentlich: Startseite, Health-Check und kurzlebige Mediendateien für Instagram/Facebook.
    if (method === "GET" && path === "/") {
      let html;
      try { html = await readFile(cfg.indexPath, "utf8"); } catch { return send(res, 404, "index.html nicht gefunden"); }
      html = html.replace('const API_BASE = "";', 'const API_BASE = "/api";');
      return send(res, 200, html, { "Content-Type": "text/html; charset=utf-8" });
    }
    if (method === "GET" && path === "/api/health") return send(res, 200, { ok: true });
    if (method === "GET" && path.startsWith("/media/")) {
      const m = service.openMedia(path.slice(7));
      if (!m) return send(res, 404, "Nicht gefunden");
      res.writeHead(200, { "Content-Type": m.type, "Cache-Control": "no-store" });
      return streamFile(m.path).pipe(res);
    }
    if (!path.startsWith("/api/")) return send(res, 404, "Nicht gefunden");

    // Schutz vor fremden Seiten: Schreibzugriffe nur von der eigenen Adresse.
    if (method !== "GET" && req.headers.origin && req.headers.origin !== new URL(cfg.publicUrl).origin) throw httpError(403, "Falsche Herkunft");

    if (method === "POST" && path === "/api/login") {
      if (!loginLimit.allow(ip(req))) throw httpError(429, "Zu viele Versuche, bitte später erneut versuchen");
      const { password } = await readJson(req);
      if (typeof password !== "string" || !checkPassword(password, cfg.adminPassword)) throw httpError(401, "Falsches Passwort");
      return send(res, 200, { ok: true }, { "Set-Cookie": cookie(makeSession(cfg.sessionKey, SESSION_TTL), SESSION_TTL / 1000) });
    }
    if (method === "POST" && path === "/api/logout") return send(res, 200, { ok: true }, { "Set-Cookie": cookie("", 0) });

    if (!authed(req)) throw httpError(401, "Nicht angemeldet");

    if (method === "GET" && path === "/api/channels") {
      const ids = store.connectedIds().filter((id) => platforms[id]);
      return send(res, 200, {
        connected: ids,
        configured: Object.keys(platforms).filter(service.configured),
        handles: Object.fromEntries(ids.map((id) => [id, store.data.accounts[id].handle])),
        missing: Object.fromEntries(Object.entries(platforms).map(([id, p]) => [id, p.missing || []])),
        unavailable: Object.keys(platforms).filter((id) => platforms[id].statsUnavailable)
      });
    }

    let m;
    if (method === "GET" && (m = path.match(/^\/api\/auth\/(\w+)$/))) {
      const p = platforms[m[1]];
      if (!p) throw httpError(404, "Unbekannte Plattform");
      if (!p.configured(cfg)) throw httpError(400, `${p.name} ist im Backend nicht eingerichtet (Zugangsdaten fehlen)`);
      const pkce = p.usesPkce ? pkcePair() : {};
      const state = newState({ platform: p.id, verifier: pkce.verifier });
      res.writeHead(302, { Location: p.authUrl({ cfg, state, challenge: pkce.challenge }), "Cache-Control": "no-store" });
      return res.end();
    }

    if (method === "GET" && (m = path.match(/^\/api\/auth\/(\w+)\/callback$/))) {
      const p = platforms[m[1]];
      const back = (q) => { res.writeHead(302, { Location: `/?${q}#/channels` }); res.end(); };
      if (!p) throw httpError(404, "Unbekannte Plattform");
      if (url.searchParams.get("error")) return back("connect_error=" + encodeURIComponent(`${p.name}: ${url.searchParams.get("error_description") || url.searchParams.get("error")}`.slice(0, 200)));
      const st = takeState(url.searchParams.get("state") || "");
      if (!st || st.platform !== p.id) return back("connect_error=" + encodeURIComponent("Anmeldung abgelaufen oder ungültig, bitte erneut versuchen"));
      try {
        const acc = await p.exchange({ cfg, code: url.searchParams.get("code"), verifier: st.verifier });
        await store.setAccount(p.id, acc);
        service.collect(p.id); // Statistik im Hintergrund holen
        return back("connected=" + p.id);
      } catch (e) {
        console.error(`[auth ${p.id}] ${e.message}`);
        return back("connect_error=" + encodeURIComponent(e.message.slice(0, 200)));
      }
    }

    if (method === "DELETE" && (m = path.match(/^\/api\/channels\/(\w+)$/))) {
      if (!platforms[m[1]]) throw httpError(404, "Unbekannte Plattform");
      await store.removeAccount(m[1]);
      return send(res, 200, {});
    }

    if (method === "GET" && path === "/api/stats") {
      const range = Number(url.searchParams.get("range"));
      if (![1, 7, 28].includes(range)) throw httpError(400, "range muss 1, 7 oder 28 sein");
      const wanted = (url.searchParams.get("platforms") || "").split(",").filter(Boolean);
      const ids = wanted.filter((id) => platforms[id] && store.account(id));
      return send(res, 200, aggregate({ store, platforms, ids, range, tz: cfg.statsTz }));
    }

    if (method === "POST" && path === "/api/posts") {
      const post = await parsePost(req);
      const results = await service.publish(post).catch(async (e) => { if (post.file) await unlink(post.file.path).catch(() => {}); throw e; });
      return send(res, 200, { results });
    }

    throw httpError(404, "Nicht gefunden");
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!e.status) console.error(e);
      if (res.headersSent) return res.end();
      send(res, e.status || 500, { error: e.status ? e.message : "Interner Fehler" });
    });
  });
  server.requestTimeout = 0; // große Uploads dürfen länger dauern
  server.on("close", () => service.stop());
  return { server, service };
}

// Start, wenn die Datei direkt ausgeführt wird.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let cfg;
  try { cfg = loadConfig(); } catch (e) { console.error("Konfiguration unvollständig:", e.message); process.exit(1); }
  const store = await new Store(cfg.dataDir, cfg.tokenKey).init();
  const { server, service } = createApp({ cfg, store });
  await service.cleanUploads();
  server.listen(cfg.port, cfg.host, () => {
    console.log(`Feet Fame läuft auf ${cfg.publicUrl} (Port ${cfg.port})`);
    const open = Object.keys(PLATFORMS).filter((id) => service.configured(id));
    console.log("Eingerichtete Plattformen:", open.length ? open.join(", ") : "keine");
    service.startScheduler();
  });
}
