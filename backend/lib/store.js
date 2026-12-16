import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Verschlüsselt ein Objekt mit AES-256-GCM. Format: iv.tag.daten (base64). */
export function seal(obj, key) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString("base64")).join(".");
}

export function open(str, key) {
  const [iv, tag, ct] = str.split(".").map((p) => Buffer.from(p, "base64"));
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString("utf8"));
}

/**
 * JSON-Datei als Speicher. Nur Zugangstokens werden verschlüsselt abgelegt,
 * Statistiken liegen im Klartext.
 * Aufbau: { accounts: {id: {sealed, handle, meta, connectedAt}}, daily: {id: {YYYY-MM-DD: {...}}}, snapshots: {id: {YYYY-MM-DD: {...}}} }
 */
export class Store {
  constructor(dir, key) {
    this.file = join(dir, "store.json");
    this.dir = dir;
    this.key = key;
    this.data = { accounts: {}, daily: {}, snapshots: {} };
    this.queue = Promise.resolve();
  }

  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    try {
      this.data = { ...this.data, ...JSON.parse(await readFile(this.file, "utf8")) };
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    return this;
  }

  save() {
    this.queue = this.queue.then(async () => {
      const tmp = this.file + ".tmp";
      await writeFile(tmp, JSON.stringify(this.data), { mode: 0o600 });
      await rename(tmp, this.file);
    });
    return this.queue;
  }

  account(id) {
    const a = this.data.accounts[id];
    return a ? { ...a, tokens: open(a.sealed, this.key) } : null;
  }

  async setAccount(id, { tokens, handle, meta }) {
    this.data.accounts[id] = { sealed: seal(tokens, this.key), handle, meta: meta || {}, connectedAt: Date.now() };
    await this.save();
  }

  async setTokens(id, tokens) {
    this.data.accounts[id].sealed = seal(tokens, this.key);
    await this.save();
  }

  async removeAccount(id) {
    delete this.data.accounts[id];
    delete this.data.daily[id];
    delete this.data.snapshots[id];
    await this.save();
  }

  connectedIds() {
    return Object.keys(this.data.accounts);
  }
}
