import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

export const creds = (cfg, ...keys) => keys.map((k) => cfg.env[k]);
export const redirectUri = (cfg, id) => `${cfg.publicUrl}/api/auth/${id}/callback`;
export const expiresAt = (seconds) => (seconds ? Date.now() + Number(seconds) * 1000 : null);

export function need(cond, message) {
  if (!cond) throw new Error(message);
}

/** Streamt eine Datei (oder einen Teil davon) als fetch-Body. */
export function fileBody(path, start, end) {
  return Readable.toWeb(createReadStream(path, start === undefined ? {} : { start, end }));
}

export const unixDay = (dateStr) => Math.floor(Date.parse(dateStr + "T00:00:00Z") / 1000);
export const dateRange = (from, to) => {
  const out = [];
  for (let t = Date.parse(from + "T00:00:00Z"); t <= Date.parse(to + "T00:00:00Z"); t += 86400000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};
