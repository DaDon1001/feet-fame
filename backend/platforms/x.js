import { api, postForm } from "../lib/oauth.js";
import { creds, redirectUri, expiresAt, need } from "./util.js";
import { readFile } from "node:fs/promises";

const AUTH = "https://x.com/i/oauth2/authorize";
const TOKEN = "https://api.x.com/2/oauth2/token";
const keys = (cfg) => creds(cfg, "X_CLIENT_ID", "X_CLIENT_SECRET");
const basic = (cfg) => "Basic " + Buffer.from(keys(cfg).join(":")).toString("base64");

const tokensFrom = (t, old = {}) => ({
  access_token: t.access_token,
  refresh_token: t.refresh_token || old.refresh_token,
  expires_at: expiresAt(t.expires_in)
});

export default {
  id: "x",
  name: "X",
  limit: 280,
  usesPkce: true,
  configured: (cfg) => keys(cfg).every(Boolean),

  authUrl({ cfg, state, challenge }) {
    return `${AUTH}?` + new URLSearchParams({
      response_type: "code", client_id: keys(cfg)[0], redirect_uri: redirectUri(cfg, "x"),
      scope: "tweet.read tweet.write users.read media.write offline.access", state,
      code_challenge: challenge, code_challenge_method: "S256"
    });
  },

  async exchange({ cfg, code, verifier }) {
    const t = await postForm(TOKEN, {
      grant_type: "authorization_code", code, redirect_uri: redirectUri(cfg, "x"), code_verifier: verifier, client_id: keys(cfg)[0]
    }, { Authorization: basic(cfg) });
    const me = await api("https://api.x.com/2/users/me", { token: t.access_token });
    return { tokens: tokensFrom(t), handle: "@" + me.data.username, meta: { userId: me.data.id } };
  },

  // X erneuert auch den Refresh-Token; der neue Wert muss gespeichert werden.
  async refresh({ cfg, tokens }) {
    const t = await postForm(TOKEN, { grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: keys(cfg)[0] }, { Authorization: basic(cfg) });
    return tokensFrom(t, tokens);
  },

  // Gesamtzahlen aus den letzten 100 eigenen Beiträgen; ältere fallen irgendwann heraus (negative Differenzen werden auf 0 gesetzt).
  async fetchTotals(ctx) {
    const me = await api("https://api.x.com/2/users/me?user.fields=public_metrics", { token: ctx.token });
    const totals = { followers: me.data.public_metrics?.followers_count || 0, views: 0, likes: 0, comments: 0, shares: 0 };
    const tw = await api(`https://api.x.com/2/users/${ctx.meta.userId}/tweets?max_results=100&exclude=retweets,replies&tweet.fields=public_metrics`, { token: ctx.token });
    for (const t of tw.data || []) {
      const m = t.public_metrics || {};
      totals.views += m.impression_count || 0; totals.likes += m.like_count || 0;
      totals.comments += m.reply_count || 0; totals.shares += (m.retweet_count || 0) + (m.quote_count || 0);
    }
    return totals;
  },

  async publish(ctx, post) {
    const body = { text: post.caption };
    if (post.file) {
      need(post.file.kind === "image", "Video-Upload für X ist noch nicht eingebaut (nur Bilder und Text)");
      const form = new FormData();
      form.append("media", new Blob([await readFile(post.file.path)], { type: post.file.mime }), "upload" + post.file.ext);
      form.append("media_category", "tweet_image");
      const up = await api("https://api.x.com/2/media/upload", { method: "POST", token: ctx.token, body: form });
      const mediaId = up.data?.id || up.media_id_string;
      need(mediaId, "X hat keine Medien-ID geliefert");
      body.media = { media_ids: [String(mediaId)] };
    }
    need(body.text || body.media, "Leerer Beitrag");
    const r = await api("https://api.x.com/2/tweets", { method: "POST", token: ctx.token, json: body });
    return { url: `https://x.com/i/status/${r.data.id}` };
  }
};
