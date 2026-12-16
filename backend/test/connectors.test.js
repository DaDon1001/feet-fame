import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { writeFile, rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../lib/config.js";
import youtube from "../platforms/youtube.js";
import tiktok from "../platforms/tiktok.js";
import x from "../platforms/x.js";
import linkedin from "../platforms/linkedin.js";
import { facebook, instagram } from "../platforms/meta.js";
import { ENV } from "./helpers.js";

/** Lokaler Mock: leitet alle fetch-Aufrufe der Plattformen auf einen eigenen Server um und protokolliert sie. */
async function mock(handler) {
  const log = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const rec = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
    log.push(rec);
    const out = handler(rec, `http://127.0.0.1:${server.address().port}`) || { status: 200, json: {} };
    res.writeHead(out.status || 200, { "Content-Type": "application/json", ...(out.headers || {}) });
    res.end(JSON.stringify(out.json ?? {}));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const u = String(url);
    return real(u.startsWith("http://127.0.0.1") ? u : u.replace(/^https:\/\/[^/]+/, `http://127.0.0.1:${port}`), init);
  };
  return { log, close: () => { globalThis.fetch = real; server.close(); server.closeAllConnections?.(); } };
}

const cfg = loadConfig({
  ...ENV, PUBLIC_URL: "https://dashboard.example", YOUTUBE_CLIENT_ID: "yid", YOUTUBE_CLIENT_SECRET: "ysec",
  TIKTOK_CLIENT_KEY: "tk", TIKTOK_CLIENT_SECRET: "ts", X_CLIENT_ID: "xid", X_CLIENT_SECRET: "xsec",
  LINKEDIN_CLIENT_ID: "lid", LINKEDIN_CLIENT_SECRET: "lsec", META_APP_ID: "mid", META_APP_SECRET: "msec"
});

async function tmpFile(size, name = "v.mp4") {
  const dir = await mkdtemp(join(tmpdir(), "ff-c-"));
  const path = join(dir, name);
  await writeFile(path, Buffer.alloc(size, 1));
  return { path, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test("Auth-Adressen enthalten Redirect, State und Prüfwert", () => {
  for (const p of [youtube, tiktok, x]) {
    const u = new URL(p.authUrl({ cfg, state: "S", challenge: "C" }));
    assert.equal(u.searchParams.get("state"), "S");
    assert.equal(u.searchParams.get("code_challenge"), "C");
    assert.equal(u.searchParams.get("redirect_uri"), `https://dashboard.example/api/auth/${p.id}/callback`);
  }
  for (const p of [linkedin, facebook, instagram]) {
    const u = new URL(p.authUrl({ cfg, state: "S" }));
    assert.equal(u.searchParams.get("state"), "S");
    assert.equal(u.searchParams.get("redirect_uri"), `https://dashboard.example/api/auth/${p.id}/callback`);
  }
  assert.ok(!youtube.configured(loadConfig(ENV)));
});

test("YouTube: Upload wird gestreamt (init, dann PUT mit Länge), nur Videos", async () => {
  const f = await tmpFile(300_000);
  const m = await mock((r, base) => {
    if (r.url.includes("uploadType=resumable")) return { headers: { Location: base + "/upload/session1" } };
    if (r.url === "/upload/session1") return { json: { id: "VID123" } };
  });
  try {
    const post = { caption: "Titel hier\nBeschreibung <b>", file: { kind: "video", path: f.path, mime: "video/mp4", size: 300_000 } };
    const r = await youtube.publish({ cfg, token: "T", meta: {} }, post);
    assert.equal(r.url, "https://youtu.be/VID123");
    const [init, put] = m.log;
    assert.equal(init.headers.authorization, "Bearer T");
    const meta = JSON.parse(init.body);
    assert.equal(meta.snippet.title, "Titel hier");
    assert.ok(!meta.snippet.description.includes("<"));
    assert.equal(meta.status.privacyStatus, "private");
    assert.equal(put.method, "PUT");
    assert.equal(put.body.length, 300_000);
    assert.equal(put.headers["content-length"], "300000");
    await assert.rejects(youtube.publish({ cfg, token: "T", meta: {} }, { caption: "x", file: { kind: "image" } }), /Video/);
  } finally { m.close(); await f.cleanup(); }
});

test("YouTube: Tagesverlauf wird in Zeilen umgewandelt, Abos = gewonnen − verloren", async () => {
  const m = await mock(() => ({ json: { rows: [["2026-03-01", 100, 10, 2, 1, 7, 2]] } }));
  try {
    const rows = await youtube.fetchDaily({ token: "T" }, "2026-03-01", "2026-03-01");
    assert.deepEqual(rows, [{ date: "2026-03-01", views: 100, likes: 10, comments: 2, shares: 1, gain: 5 }]);
    assert.match(m.log[0].url, /startDate=2026-03-01/);
  } finally { m.close(); }
});

test("TikTok: Upload in Teilen mit korrekten Content-Range-Angaben, Rest im letzten Teil", async () => {
  const size = 25 * 1024 * 1024 + 123; // 2 volle Teile à 10 MB, der letzte nimmt den Rest (5 MB + 123)
  const f = await tmpFile(size);
  const m = await mock((r, base) => {
    if (r.url.startsWith("/v2/post/publish/video/init")) return { json: { data: { publish_id: "P1", upload_url: base + "/up" } } };
    if (r.url === "/up") return { status: 206 };
    if (r.url.startsWith("/v2/post/publish/status")) return { json: { data: { status: "PUBLISH_COMPLETE" } } };
  });
  try {
    const r = await tiktok.publish({ cfg, token: "T" }, { caption: "hi", file: { kind: "video", path: f.path, mime: "video/mp4", size } });
    assert.match(r.note, /nur für dich/);
    const init = JSON.parse(m.log[0].body);
    assert.equal(init.source_info.total_chunk_count, 2);
    assert.equal(init.post_info.privacy_level, "SELF_ONLY");
    const ups = m.log.filter((l) => l.url === "/up");
    assert.equal(ups.length, 2);
    const C = 10 * 1024 * 1024;
    assert.equal(ups[0].headers["content-range"], `bytes 0-${C - 1}/${size}`);
    assert.equal(ups[1].headers["content-range"], `bytes ${C}-${size - 1}/${size}`);
    assert.equal(ups[0].body.length + ups[1].body.length, size);
  } finally { m.close(); await f.cleanup(); }
});

test("TikTok: Summen über mehrere Seiten der Videoliste", async () => {
  let page = 0;
  const m = await mock((r) => {
    if (r.url.startsWith("/v2/user/info")) return { json: { data: { user: { follower_count: 42 } } } };
    page++;
    return { json: { data: { videos: [{ view_count: 100, like_count: 10, comment_count: 1, share_count: 2 }], has_more: page < 2, cursor: page } } };
  });
  try {
    assert.deepEqual(await tiktok.fetchTotals({ token: "T" }), { followers: 42, views: 200, likes: 20, comments: 2, shares: 4 });
  } finally { m.close(); }
});

test("X: Bild wird als multipart hochgeladen, Beitrag verweist auf die Medien-ID; Video wird klar abgelehnt", async () => {
  const f = await tmpFile(2000, "b.png");
  const m = await mock((r) => (r.url.startsWith("/2/media/upload") ? { json: { data: { id: "M9" } } } : { json: { data: { id: "T77" } } }));
  try {
    const r = await x.publish({ token: "T" }, { caption: "Hallo", file: { kind: "image", path: f.path, mime: "image/png", ext: ".png" } });
    assert.equal(r.url, "https://x.com/i/status/T77");
    assert.match(m.log[0].headers["content-type"], /multipart\/form-data/);
    assert.deepEqual(JSON.parse(m.log[1].body), { text: "Hallo", media: { media_ids: ["M9"] } });
    await assert.rejects(x.publish({ token: "T" }, { caption: "x", file: { kind: "video" } }), /Video/);
  } finally { m.close(); await f.cleanup(); }
});

test("LinkedIn: Sonderzeichen im Text werden maskiert, Version und Autor werden gesendet", async () => {
  const m = await mock(() => ({ status: 201, headers: { "x-restli-id": "urn:li:share:1" }, json: {} }));
  try {
    const r = await linkedin.publish({ cfg, token: "T", meta: { author: "urn:li:person:abc" } }, { caption: "Hi (Test) #tag @wer", file: null });
    assert.equal(r.url, "https://www.linkedin.com/feed/update/urn:li:share:1");
    const body = JSON.parse(m.log[0].body);
    assert.equal(body.commentary, "Hi \\(Test\\) \\#tag \\@wer");
    assert.equal(body.author, "urn:li:person:abc");
    assert.ok(m.log[0].headers["linkedin-version"]);
  } finally { m.close(); }
});

test("Instagram/Facebook: Veröffentlichen verlangt eine öffentliche https-Adresse", async () => {
  const local = loadConfig({ ...ENV, META_APP_ID: "a", META_APP_SECRET: "b" }); // PUBLIC_URL = http://localhost
  const post = { caption: "x", file: { kind: "image", publicUrl: "http://localhost/media/a.png" } };
  await assert.rejects(instagram.publish({ cfg: local, token: "T", meta: { igId: "1" } }, post), /https/);
  await assert.rejects(facebook.publish({ cfg: local, token: "T", meta: { pageId: "1" } }, post), /https/);
});

test("Instagram: Container anlegen, auf FINISHED warten, dann veröffentlichen", async () => {
  const m = await mock((r) => {
    if (r.url.startsWith("/v23.0/IG1/media_publish")) return { json: { id: "MEDIA1" } };
    if (r.url.startsWith("/v23.0/IG1/media")) return { json: { id: "CONT1" } };
    if (r.url.startsWith("/v23.0/CONT1")) return { json: { status_code: "FINISHED" } };
    if (r.url.startsWith("/v23.0/MEDIA1")) return { json: { permalink: "https://instagram.com/p/abc" } };
  });
  try {
    const post = { caption: "Hallo", file: { kind: "video", publicUrl: "https://dashboard.example/media/a.mp4" } };
    const r = await instagram.publish({ cfg, token: "T", meta: { igId: "IG1" } }, post);
    assert.equal(r.url, "https://instagram.com/p/abc");
    const body = JSON.parse(m.log[0].body);
    assert.equal(body.media_type, "REELS"); assert.equal(body.video_url, post.file.publicUrl);
  } finally { m.close(); }
});
