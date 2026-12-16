import { api, postForm, pkcePair } from "../lib/oauth.js";
import { creds, redirectUri, expiresAt, need, fileBody } from "./util.js";

const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly"
].join(" ");

const keys = (cfg) => creds(cfg, "YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET");

export default {
  id: "youtube",
  name: "YouTube",
  limit: 5000,
  usesPkce: true,
  configured: (cfg) => keys(cfg).every(Boolean),

  authUrl({ cfg, state, challenge }) {
    const [id] = keys(cfg);
    return `${AUTH}?` + new URLSearchParams({
      client_id: id, redirect_uri: redirectUri(cfg, "youtube"), response_type: "code", scope: SCOPES,
      state, code_challenge: challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent"
    });
  },

  async exchange({ cfg, code, verifier }) {
    const [client_id, client_secret] = keys(cfg);
    const t = await postForm(TOKEN, {
      code, client_id, client_secret, redirect_uri: redirectUri(cfg, "youtube"), grant_type: "authorization_code", code_verifier: verifier
    });
    const me = await api("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { token: t.access_token });
    const ch = me.items?.[0];
    need(ch, "Zu diesem Google-Konto gehört kein YouTube-Kanal");
    return {
      tokens: { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: expiresAt(t.expires_in) },
      handle: ch.snippet.customUrl || ch.snippet.title,
      meta: { channelId: ch.id }
    };
  },

  async refresh({ cfg, tokens }) {
    const [client_id, client_secret] = keys(cfg);
    const t = await postForm(TOKEN, { client_id, client_secret, refresh_token: tokens.refresh_token, grant_type: "refresh_token" });
    return { ...tokens, access_token: t.access_token, expires_at: expiresAt(t.expires_in) };
  },

  async fetchTotals(ctx) {
    const r = await api("https://www.googleapis.com/youtube/v3/channels?part=statistics&mine=true", { token: ctx.token });
    return { followers: Number(r.items?.[0]?.statistics?.subscriberCount || 0) };
  },

  async fetchDaily(ctx, from, to) {
    const q = new URLSearchParams({
      ids: "channel==MINE", startDate: from, endDate: to, dimensions: "day", sort: "day",
      metrics: "views,likes,comments,shares,subscribersGained,subscribersLost"
    });
    const r = await api(`https://youtubeanalytics.googleapis.com/v2/reports?${q}`, { token: ctx.token });
    return (r.rows || []).map(([date, views, likes, comments, shares, gained, lost]) => ({ date, views, likes, comments, shares, gain: gained - lost }));
  },

  async publish(ctx, post) {
    need(post.file?.kind === "video", "YouTube braucht ein Video");
    const lines = post.caption.split("\n").map((l) => l.trim()).filter(Boolean);
    const title = (lines[0] || "Neues Video").replace(/[<>]/g, "").slice(0, 100);
    const privacy = ctx.cfg.env.YOUTUBE_PRIVACY || "private"; // ungeprüfte API-Projekte können nur privat hochladen
    const init = await api(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST", token: ctx.token, raw: true,
        headers: { "X-Upload-Content-Length": String(post.file.size), "X-Upload-Content-Type": post.file.mime },
        json: { snippet: { title, description: post.caption.replace(/[<>]/g, ""), categoryId: "22" }, status: { privacyStatus: privacy, selfDeclaredMadeForKids: false } }
      }
    );
    const location = init.headers.get("location");
    need(location, "YouTube hat keine Upload-Adresse geliefert");
    const done = await api(location, {
      method: "PUT", token: ctx.token, body: fileBody(post.file.path), duplex: "half",
      headers: { "Content-Type": post.file.mime, "Content-Length": String(post.file.size) }
    });
    return { url: `https://youtu.be/${done.id}`, note: privacy === "private" ? "als privat hochgeladen" : undefined };
  }
};
