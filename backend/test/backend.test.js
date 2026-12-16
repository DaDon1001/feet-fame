import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { seal, open } from "../lib/store.js";
import { makeSession, verifySession, checkPassword, RateLimiter, parseCookies } from "../lib/auth.js";
import { lastDays, shift, daysBetween, aggregate, collectAccount } from "../lib/stats.js";
import { loadConfig } from "../lib/config.js";
import { boot, ENV, fake, calls } from "./helpers.js";

const key = Buffer.alloc(32, 7);

test("Tokens werden verschlüsselt und nur mit dem richtigen Schlüssel gelesen", () => {
  const s = seal({ access_token: "abc" }, key);
  assert.ok(!s.includes("abc"));
  assert.deepEqual(open(s, key), { access_token: "abc" });
  assert.throws(() => open(s, Buffer.alloc(32, 8)));
  const t = s.split("."); t[2] = Buffer.from("manipuliert").toString("base64");
  assert.throws(() => open(t.join("."), key));
});

test("Sitzungscookie: gültig, manipuliert, abgelaufen", () => {
  const c = makeSession(key, 1000, 5000);
  assert.ok(verifySession(key, c, 5500));
  assert.ok(!verifySession(key, c, 7000));
  assert.ok(!verifySession(key, c.replace(/.$/, "x"), 5500));
  assert.ok(!verifySession(Buffer.alloc(32, 1), c, 5500));
  assert.ok(!verifySession(key, undefined));
  assert.ok(!verifySession(key, "99999999999999.abc"));
});

test("Passwortprüfung und Begrenzung der Versuche", () => {
  assert.ok(checkPassword("a", "a")); assert.ok(!checkPassword("a", "b"));
  const l = new RateLimiter(2, 1000);
  assert.ok(l.allow("ip", 0)); assert.ok(l.allow("ip", 1)); assert.ok(!l.allow("ip", 2)); assert.ok(l.allow("ip", 2000));
  assert.deepEqual(parseCookies("a=1; ff_session=x.y"), { a: "1", ff_session: "x.y" });
});

test("Konfiguration verlangt SECRET und Passwort", () => {
  assert.throws(() => loadConfig({}), /SECRET/);
  assert.throws(() => loadConfig({ SECRET: "kurz", ADMIN_PASSWORD: "geheim-passwort" }), /32/);
  assert.throws(() => loadConfig({ SECRET: "x".repeat(40), ADMIN_PASSWORD: "kurz" }), /8/);
  assert.ok(loadConfig(ENV).tokenKey.length === 32);
});

test("Datumsfunktionen: gestern ist der letzte Tag", () => {
  const now = new Date("2026-03-30T10:00:00Z");
  const d = lastDays(3, "UTC", now);
  assert.deepEqual(d, ["2026-03-27", "2026-03-28", "2026-03-29"]);
  assert.equal(shift("2026-03-01", -1), "2026-02-28");
  assert.equal(daysBetween("2026-03-27", "2026-03-30"), 3);
  // Sommerzeitumstellung in Berlin (29.03.2026) liefert keine doppelten oder fehlenden Tage
  const b = lastDays(5, "Europe/Berlin", new Date("2026-03-31T10:00:00Z"));
  assert.equal(new Set(b).size, 5);
  assert.deepEqual(b, ["2026-03-26", "2026-03-27", "2026-03-28", "2026-03-29", "2026-03-30"]);
});

test("Statistik: Summen je Zeitraum, Vergleich und Serie", async () => {
  const days = lastDays(56, "UTC", new Date("2026-03-30T10:00:00Z"));
  const store = { data: { daily: { fake: Object.fromEntries(days.map((k, i) => [k, { views: i < 28 ? 10 : 20, likes: 1, comments: 0, shares: 0, gain: 2 }])) }, snapshots: { fake: { "2026-03-30": { followers: 500 } } } }, save: async () => {} };
  const now = new Date("2026-03-30T10:00:00Z");
  const a28 = aggregate({ store, platforms: { fake }, ids: ["fake"], range: 28, tz: "UTC", now });
  assert.equal(a28.rows.fake.cur.views, 28 * 20);
  assert.equal(a28.rows.fake.prev.views, 28 * 10);
  assert.equal(a28.rows.fake.followers, 500);
  assert.equal(a28.rows.fake.days, 56);
  assert.deepEqual(a28.rows.fake.missing, ["shares"]);
  assert.equal(a28.series.length, 28);
  const a1 = aggregate({ store, platforms: { fake }, ids: ["fake"], range: 1, tz: "UTC", now });
  assert.equal(a1.rows.fake.cur.views, 20);
  assert.equal(a1.series.length, 7);
  const a7 = aggregate({ store, platforms: { fake }, ids: ["fake"], range: 7, tz: "UTC", now });
  assert.equal(a7.rows.fake.cur.gain, 14);
});

test("Sammeln: Plattform ohne Tagesverlauf leitet Tageswerte aus Schnappschüssen ab", async () => {
  const store = { data: { daily: {}, snapshots: { snap: { "2026-03-26": { followers: 100, views: 1000, likes: 10, comments: 1, shares: 1 } } } }, save: async () => {} };
  const platform = { async fetchTotals() { return { followers: 130, views: 1600, likes: 16, comments: 1, shares: 4 }; } };
  await collectAccount({ id: "snap", platform, ctx: {}, store, tz: "UTC", now: new Date("2026-03-30T10:00:00Z") });
  // 4 Tage Lücke (26.–29.): 600 Aufrufe / 4 = 150 je Tag, 30 neue Follower / 4 ≈ 8 je Tag
  assert.equal(store.data.daily.snap["2026-03-26"].views, 150);
  assert.equal(store.data.daily.snap["2026-03-29"].views, 150);
  assert.equal(store.data.daily.snap["2026-03-29"].gain, 8);
  assert.equal(store.data.daily.snap["2026-03-30"], undefined);
  // Rückgang bei Gesamtzahlen (alter Beitrag fällt heraus) wird nicht negativ
  store.data.snapshots.snap["2026-03-29"] = { followers: 130, views: 5000 };
  await collectAccount({ id: "snap", platform, ctx: {}, store, tz: "UTC", now: new Date("2026-03-30T12:00:00Z") });
  assert.equal(store.data.daily.snap["2026-03-29"].views, 0);
});

test("Server: ohne Anmeldung gesperrt, falsches Passwort abgelehnt, Anmeldung ok", async (t) => {
  const app = await boot(); t.after(app.close);
  assert.equal((await fetch(app.base + "/api/channels")).status, 401);
  assert.equal((await fetch(app.base + "/api/stats?range=7")).status, 401);
  const bad = await fetch(app.base + "/api/login", { method: "POST", body: JSON.stringify({ password: "falsch" }) });
  assert.equal(bad.status, 401);
  assert.equal((await fetch(app.base + "/api/health")).status, 200);
  const ok = await fetch(app.base + "/api/login", { method: "POST", body: JSON.stringify({ password: ENV.ADMIN_PASSWORD }) });
  assert.equal(ok.status, 200);
  const c = ok.headers.get("set-cookie");
  assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Lax/);
});

test("Server: fremde Herkunft bei Schreibzugriffen wird abgelehnt", async (t) => {
  const app = await boot(); t.after(app.close);
  const r = await fetch(app.base + "/api/login", { method: "POST", headers: { Origin: "https://boese.example" }, body: JSON.stringify({ password: ENV.ADMIN_PASSWORD }) });
  assert.equal(r.status, 403);
});

async function login(app) {
  const r = await fetch(app.base + "/api/login", { method: "POST", body: JSON.stringify({ password: ENV.ADMIN_PASSWORD }) });
  const cookie = r.headers.get("set-cookie").split(";")[0];
  return (path, opt = {}) => fetch(app.base + path, { redirect: "manual", ...opt, headers: { Cookie: cookie, ...(opt.headers || {}) } });
}

test("Server: Verbinden, Statistik, Posten, Trennen (mit erfundener Plattform)", async (t) => {
  const app = await boot(); t.after(app.close);
  const f = await login(app);

  let ch = await (await f("/api/channels")).json();
  assert.deepEqual(ch.connected, []); assert.deepEqual(ch.configured, ["fake"]);

  // OAuth-Start leitet mit State und PKCE weiter
  const start = await f("/api/auth/fake");
  assert.equal(start.status, 302);
  const loc = new URL(start.headers.get("location"));
  const state = loc.searchParams.get("state");
  assert.ok(state && loc.searchParams.get("challenge"));

  // Rückkehr mit falschem State, richtigem State, und der State ist nur einmal gültig
  assert.match((await f(`/api/auth/fake/callback?code=good&state=falsch`)).headers.get("location"), /connect_error/);
  const cb = await f(`/api/auth/fake/callback?code=good&state=${state}`);
  assert.match(cb.headers.get("location"), /connected=fake/);
  assert.match((await f(`/api/auth/fake/callback?code=good&state=${state}`)).headers.get("location"), /connect_error/);

  ch = await (await f("/api/channels")).json();
  assert.deepEqual(ch.connected, ["fake"]); assert.equal(ch.handles.fake, "@fake");
  assert.ok(!JSON.stringify(app.store.data).includes('"tok"'), "Token liegt nicht im Klartext im Speicher");
  assert.ok(!JSON.stringify(app.store.data.accounts).includes("tok\""));

  await app.service.collect("fake");
  const stats = await (await f("/api/stats?range=7&platforms=fake")).json();
  assert.equal(stats.rows.fake.cur.views, 700);
  assert.equal(stats.rows.fake.followers, 1000);
  assert.equal((await f("/api/stats?range=5&platforms=fake")).status, 400);

  // Posten: Bild + Text
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const form = new FormData();
  form.append("caption", "Hallo"); form.append("platforms", "fake");
  form.append("media", new Blob([png], { type: "image/png" }), "bild.png");
  const post = await f("/api/posts", { method: "POST", body: form });
  assert.equal(post.status, 200);
  const body = await post.json();
  assert.deepEqual(body.results, [{ platform: "fake", ok: true, url: "https://fake.example/1" }]);
  const last = calls.published.at(-1);
  assert.equal(last.file.kind, "image");
  assert.match(last.file.publicUrl, /\/media\/[0-9a-f]{48}\.png$/);
  assert.deepEqual(readdirSync(join(app.dir, "uploads")), [], "Upload wurde danach gelöscht");
  assert.equal((await fetch(last.file.publicUrl)).status, 404, "öffentliche Adresse ist nach dem Posten weg");

  // Fehler einer Plattform wird je Kanal gemeldet
  const bad = new FormData(); bad.append("caption", "boom"); bad.append("platforms", "fake");
  const r = await (await f("/api/posts", { method: "POST", body: bad })).json();
  assert.equal(r.results[0].ok, false); assert.match(r.results[0].error, /nein/);

  // Prüfungen: zu lang, nicht verbunden, leer, falscher Dateityp
  const long = new FormData(); long.append("caption", "x".repeat(21)); long.append("platforms", "fake");
  assert.equal((await f("/api/posts", { method: "POST", body: long })).status, 400);
  const none = new FormData(); none.append("caption", "x"); none.append("platforms", "youtube");
  assert.equal((await f("/api/posts", { method: "POST", body: none })).status, 400);
  const empty = new FormData(); empty.append("platforms", "fake");
  assert.equal((await f("/api/posts", { method: "POST", body: empty })).status, 400);
  const exe = new FormData(); exe.append("platforms", "fake"); exe.append("media", new Blob(["MZ"], { type: "image/png" }), "x.exe");
  assert.equal((await f("/api/posts", { method: "POST", body: exe })).status, 415);
  assert.deepEqual(readdirSync(join(app.dir, "uploads")), []);

  // Trennen löscht Konto und Statistik
  assert.equal((await f("/api/channels/fake", { method: "DELETE" })).status, 200);
  assert.deepEqual((await (await f("/api/channels")).json()).connected, []);
  assert.equal(app.store.data.daily.fake, undefined);
});

test("Server: zu große Datei wird abgelehnt und nicht gespeichert", async (t) => {
  const app = await boot(); t.after(app.close);
  app.cfg.maxUploadBytes = 1000; // wirkt für neue Anfragen, da die Konfiguration pro Anfrage gelesen wird
  const f = await login(app);
  await app.store.setAccount("fake", { tokens: { access_token: "t" }, handle: "@f", meta: {} });
  const form = new FormData();
  form.append("platforms", "fake"); form.append("caption", "x");
  form.append("media", new Blob([Buffer.alloc(5000)], { type: "image/png" }), "gross.png");
  const r = await f("/api/posts", { method: "POST", body: form });
  assert.equal(r.status, 413);
  assert.deepEqual(readdirSync(join(app.dir, "uploads")), []);
});

test("Server: Startseite bekommt die API-Adresse, sonst nichts wird ausgeliefert", async (t) => {
  const app = await boot(); t.after(app.close);
  const html = await (await fetch(app.base + "/")).text();
  assert.match(html, /const API_BASE = "\/api";/);
  assert.equal((await fetch(app.base + "/store.json")).status, 404);
  assert.equal((await fetch(app.base + "/../package.json")).status, 404);
  assert.equal((await fetch(app.base + "/media/..%2Fstore.json")).status, 404);
});

test("Server: nicht eingerichtete Plattform liefert eine klare Meldung", async (t) => {
  const unconfigured = { ...fake, id: "fake", configured: () => false };
  const app = await boot({ fake: unconfigured }); t.after(app.close);
  const f = await login(app);
  const r = await f("/api/auth/fake");
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /nicht eingerichtet/);
});
