import { api, postForm, poll } from "../lib/oauth.js";
import { creds, redirectUri, expiresAt, need, fileBody } from "./util.js";
import { stat } from "node:fs/promises";

const AUTH = "https://www.tiktok.com/v2/auth/authorize/";
const TOKEN = "https://open.tiktokapis.com/v2/oauth/token/";
const API = "https://open.tiktokapis.com/v2";
const keys = (cfg) => creds(cfg, "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET");
const CHUNK = 10 * 1024 * 1024;

function tokensFrom(t, old = {}) {
  return { access_token: t.access_token, refresh_token: t.refresh_token || old.refresh_token, expires_at: expiresAt(t.expires_in) };
}

export default {
  id: "tiktok",
  name: "TikTok",
  limit: 2200,
  usesPkce: true,
  configured: (cfg) => keys(cfg).every(Boolean),

  authUrl({ cfg, state, challenge }) {
    return `${AUTH}?` + new URLSearchParams({
      client_key: keys(cfg)[0], response_type: "code", scope: "user.info.basic,user.info.stats,video.list,video.publish",
      redirect_uri: redirectUri(cfg, "tiktok"), state, code_challenge: challenge, code_challenge_method: "S256"
    });
  },

  async exchange({ cfg, code, verifier }) {
    const [client_key, client_secret] = keys(cfg);
    const t = await postForm(TOKEN, { client_key, client_secret, code, grant_type: "authorization_code", redirect_uri: redirectUri(cfg, "tiktok"), code_verifier: verifier });
    need(t.access_token, "TikTok hat keinen Zugangstoken geliefert");
    const me = await api(`${API}/user/info/?fields=open_id,display_name,username`, { token: t.access_token });
    const u = me.data?.user || {};
    return { tokens: tokensFrom(t), handle: u.username ? "@" + u.username : u.display_name || "TikTok", meta: { openId: t.open_id || u.open_id } };
  },

  async refresh({ cfg, tokens }) {
    const [client_key, client_secret] = keys(cfg);
    const t = await postForm(TOKEN, { client_key, client_secret, grant_type: "refresh_token", refresh_token: tokens.refresh_token });
    return tokensFrom(t, tokens);
  },

  // TikTok liefert nur Gesamtzahlen; Tageswerte entstehen aus der Differenz der täglichen Schnappschüsse.
  async fetchTotals(ctx) {
    const me = await api(`${API}/user/info/?fields=follower_count`, { token: ctx.token });
    const totals = { followers: me.data?.user?.follower_count || 0, views: 0, likes: 0, comments: 0, shares: 0 };
    let cursor;
    for (let page = 0; page < 10; page++) {
      const r = await api(`${API}/video/list/?fields=id,like_count,comment_count,share_count,view_count`, {
        method: "POST", token: ctx.token, json: { max_count: 20, ...(cursor ? { cursor } : {}) }
      });
      for (const v of r.data?.videos || []) {
        totals.views += v.view_count || 0; totals.likes += v.like_count || 0;
        totals.comments += v.comment_count || 0; totals.shares += v.share_count || 0;
      }
      if (!r.data?.has_more) break;
      cursor = r.data.cursor;
    }
    return totals;
  },

  async publish(ctx, post) {
    need(post.file?.kind === "video", "TikTok braucht ein Video");
    const size = (await stat(post.file.path)).size;
    const chunk = size < CHUNK ? size : CHUNK;
    const total = Math.max(1, Math.floor(size / chunk)); // der letzte Teil nimmt den Rest auf
    const privacy = ctx.cfg.env.TIKTOK_PRIVACY || "SELF_ONLY"; // ungeprüfte Apps dürfen nur privat posten
    const init = await api(`${API}/post/publish/video/init/`, {
      method: "POST", token: ctx.token,
      json: {
        post_info: { title: post.caption.slice(0, 2200), privacy_level: privacy },
        source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunk, total_chunk_count: total }
      }
    });
    const { publish_id, upload_url } = init.data || {};
    need(upload_url, "TikTok hat keine Upload-Adresse geliefert");
    for (let i = 0; i < total; i++) {
      const start = i * chunk, end = i === total - 1 ? size - 1 : start + chunk - 1;
      await api(upload_url, {
        method: "PUT", raw: true, body: fileBody(post.file.path, start, end), duplex: "half",
        headers: { "Content-Type": post.file.mime, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${size}` }
      });
    }
    await poll(async () => {
      const s = await api(`${API}/post/publish/status/fetch/`, { method: "POST", token: ctx.token, json: { publish_id } });
      const st = s.data?.status;
      if (st === "FAILED") throw new Error("TikTok: " + (s.data?.fail_reason || "Veröffentlichung fehlgeschlagen"));
      return st === "PUBLISH_COMPLETE" || st === "SEND_TO_USER_INBOX";
    }, { every: 4000, timeoutMs: 3 * 60 * 1000 });
    return { note: privacy === "SELF_ONLY" ? "nur für dich sichtbar (App noch nicht von TikTok geprüft)" : undefined };
  }
};
