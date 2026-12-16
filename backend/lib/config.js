import { hkdfSync } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export function loadConfig(env = process.env) {
  const need = (k) => {
    if (!env[k]) throw new Error(`Umgebungsvariable ${k} fehlt (siehe .env.example)`);
    return env[k];
  };
  const secret = need("SECRET");
  if (secret.length < 32) throw new Error("SECRET muss mindestens 32 Zeichen lang sein");
  const adminPassword = need("ADMIN_PASSWORD");
  if (adminPassword.length < 8) throw new Error("ADMIN_PASSWORD muss mindestens 8 Zeichen lang sein");

  const port = Number(env.PORT || 8787);
  const publicUrl = (env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, "");
  const derive = (info) => Buffer.from(hkdfSync("sha256", secret, "feet-fame", info, 32));

  return {
    port,
    host: env.HOST || "0.0.0.0",
    publicUrl,
    secure: publicUrl.startsWith("https://"),
    adminPassword,
    sessionKey: derive("session"),
    tokenKey: derive("tokens"),
    dataDir: env.DATA_DIR || join(here, "..", "data"),
    indexPath: env.INDEX_PATH || join(here, "..", "..", "index.html"),
    maxUploadBytes: Number(env.MAX_UPLOAD_MB || 500) * 1024 * 1024,
    statsTz: env.STATS_TZ || "Europe/Berlin",
    trustProxy: env.TRUST_PROXY === "1",
    collectEveryMs: Number(env.COLLECT_EVERY_HOURS || 6) * 3600 * 1000,
    env
  };
}
