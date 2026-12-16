import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../lib/config.js";
import { Store } from "../lib/store.js";
import { createApp } from "../server.js";

export const ENV = { SECRET: "x".repeat(40), ADMIN_PASSWORD: "geheim-passwort", PUBLIC_URL: "http://localhost:0", COLLECT_EVERY_HOURS: "1000" };

export const calls = { published: [] };

/** Erfundene Plattform ohne Netzwerk, mit Tagesverlauf. */
export const fake = {
  id: "fake", name: "Fake", limit: 20, usesPkce: true, missing: ["shares"],
  configured: () => true,
  authUrl: ({ state, challenge }) => `https://provider.example/auth?state=${state}&challenge=${challenge}`,
  async exchange({ code, verifier }) {
    if (code !== "good" || !verifier) throw new Error("falscher Code");
    return { tokens: { access_token: "tok", refresh_token: "ref", expires_at: null }, handle: "@fake", meta: { id: 1 } };
  },
  async fetchTotals() { return { followers: 1000 }; },
  async fetchDaily(ctx, from, to) {
    const out = [];
    for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
      out.push({ date: new Date(t).toISOString().slice(0, 10), views: 100, likes: 10, comments: 1, shares: 0, gain: 5 });
    }
    return out;
  },
  async publish(ctx, post) {
    calls.published.push(post);
    if (post.caption.includes("boom")) throw new Error("Plattform sagt nein");
    return { url: "https://fake.example/1" };
  }
};

export async function boot(platforms = { fake }) {
  const dir = await mkdtemp(join(tmpdir(), "ff-test-"));
  const cfg = loadConfig({ ...ENV, DATA_DIR: dir });
  const store = await new Store(dir, cfg.tokenKey).init();
  const { server, service } = createApp({ cfg, store, platforms });
  await service.cleanUploads();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  cfg.publicUrl = base; // Herkunftsprüfung und Medien-Adressen auf den Testport ausrichten
  return { server, service, store, cfg, base, dir, close: async () => { server.close(); server.closeAllConnections?.(); await rm(dir, { recursive: true, force: true }); } };
}
