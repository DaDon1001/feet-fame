import { api, postForm, poll } from "../lib/oauth.js";
import { creds, redirectUri, need, unixDay, dateRange } from "./util.js";

const ver = (cfg) => cfg.env.META_GRAPH_VERSION || "v23.0";
const graph = (cfg, path) => `https://graph.facebook.com/${ver(cfg)}/${path}`;
const keys = (cfg) => creds(cfg, "META_APP_ID", "META_APP_SECRET");
const configured = (cfg) => keys(cfg).every(Boolean);

function make({ id, name, limit, scope, pickPage, describe }) {
  return {
    id, name, limit, configured,

    authUrl({ cfg, state }) {
      return `https://www.facebook.com/${ver(cfg)}/dialog/oauth?` + new URLSearchParams({
        client_id: keys(cfg)[0], redirect_uri: redirectUri(cfg, id), state, scope, response_type: "code"
      });
    },

    async exchange({ cfg, code }) {
      const [client_id, client_secret] = keys(cfg);
      const short = await postForm(graph(cfg, "oauth/access_token"), { client_id, client_secret, redirect_uri: redirectUri(cfg, id), code });
      const long = await postForm(graph(cfg, "oauth/access_token"), {
        grant_type: "fb_exchange_token", client_id, client_secret, fb_exchange_token: short.access_token
      });
      const pages = await api(graph(cfg, "me/accounts?" + new URLSearchParams({
        fields: "id,name,access_token,instagram_business_account{id,username}", limit: "50"
      })), { token: long.access_token });
      const wanted = cfg.env.META_PAGE_ID;
      const page = pickPage(pages.data || [], wanted);
      need(page, id === "instagram"
        ? "Keine Facebook-Seite mit verbundenem Instagram-Geschäftskonto gefunden"
        : "Keine Facebook-Seite gefunden (du brauchst Admin-Rechte auf einer Seite)");
      // Seiten-Tokens aus einem langlebigen Nutzer-Token laufen nicht ab.
      return {
        tokens: { access_token: page.access_token, expires_at: null },
        handle: describe(page),
        meta: { pageId: page.id, igId: page.instagram_business_account?.id }
      };
    }
  };
}

export const facebook = {
  ...make({
    id: "facebook", name: "Facebook", limit: 63206,
    scope: "pages_show_list,pages_read_engagement,pages_manage_posts,read_insights",
    pickPage: (pages, wanted) => (wanted ? pages.find((p) => p.id === wanted) : pages[0]),
    describe: (p) => p.name
  }),
  // Die Seiten-Statistik der Graph API liefert Aufrufe, aber keine Likes/Kommentare/Shares pro Tag.
  missing: ["likes", "comments", "shares"],

  async fetchTotals(ctx) {
    const r = await api(graph(ctx.cfg, `${ctx.meta.pageId}?fields=followers_count`), { token: ctx.token });
    return { followers: r.followers_count || 0 };
  },

  async fetchDaily(ctx, from, to) {
    // "until" ist exklusiv, daher einen Tag dazugeben.
    const until = unixDay(to) + 86400;
    const r = await api(graph(ctx.cfg, `${ctx.meta.pageId}/insights?` + new URLSearchParams({
      metric: "page_media_view", period: "day", since: String(unixDay(from)), until: String(until)
    })), { token: ctx.token });
    const values = r.data?.[0]?.values || [];
    // end_time ist das Ende des Tages (00:00 des Folgetags), der Wert gehört zum Vortag.
    return values.map((v) => ({
      date: new Date(Date.parse(v.end_time) - 86400000).toISOString().slice(0, 10),
      views: v.value || 0
    }));
  },

  async publish(ctx, post) {
    const { pageId } = ctx.meta;
    const f = post.file;
    if (f) need(ctx.cfg.publicUrl.startsWith("https://"), "PUBLIC_URL muss eine öffentlich erreichbare https-Adresse sein, damit Meta die Datei laden kann");
    let r;
    if (!f) r = await api(graph(ctx.cfg, `${pageId}/feed`), { method: "POST", token: ctx.token, json: { message: post.caption } });
    else if (f.kind === "image") r = await api(graph(ctx.cfg, `${pageId}/photos`), { method: "POST", token: ctx.token, json: { url: f.publicUrl, caption: post.caption, published: true } });
    else r = await api(graph(ctx.cfg, `${pageId}/videos`), { method: "POST", token: ctx.token, json: { file_url: f.publicUrl, description: post.caption } });
    const postId = r.post_id || r.id;
    return { url: `https://www.facebook.com/${postId}` };
  }
};

export const instagram = {
  ...make({
    id: "instagram", name: "Instagram", limit: 2200,
    scope: "instagram_basic,instagram_content_publish,instagram_manage_insights,pages_show_list,pages_read_engagement",
    pickPage: (pages, wanted) => pages.filter((p) => p.instagram_business_account && (!wanted || p.id === wanted))[0],
    describe: (p) => "@" + p.instagram_business_account.username
  }),

  async fetchTotals(ctx) {
    const r = await api(graph(ctx.cfg, `${ctx.meta.igId}?fields=followers_count`), { token: ctx.token });
    return { followers: r.followers_count || 0 };
  },

  // Instagram liefert Summen pro Zeitraum, deshalb eine Abfrage je fehlendem Tag.
  async fetchDaily(ctx, from, to, { skip }) {
    const out = [];
    for (const date of dateRange(from, to)) {
      if (skip(date)) continue;
      const since = unixDay(date);
      const r = await api(graph(ctx.cfg, `${ctx.meta.igId}/insights?` + new URLSearchParams({
        metric: "views,likes,comments,shares", metric_type: "total_value", period: "day", since: String(since), until: String(since + 86400)
      })), { token: ctx.token });
      const row = { date };
      for (const m of r.data || []) row[m.name] = m.total_value?.value || 0;
      out.push(row);
    }
    return out;
  },

  async publish(ctx, post) {
    const f = post.file;
    need(f, "Instagram braucht ein Bild oder Video");
    need(ctx.cfg.publicUrl.startsWith("https://"), "PUBLIC_URL muss eine öffentlich erreichbare https-Adresse sein, damit Meta die Datei laden kann");
    const { igId } = ctx.meta;
    const body = f.kind === "image"
      ? { image_url: f.publicUrl, caption: post.caption }
      : { media_type: "REELS", video_url: f.publicUrl, caption: post.caption };
    const container = await api(graph(ctx.cfg, `${igId}/media`), { method: "POST", token: ctx.token, json: body });
    await poll(async () => {
      const s = await api(graph(ctx.cfg, `${container.id}?fields=status_code`), { token: ctx.token });
      if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new Error("Instagram konnte die Datei nicht verarbeiten");
      return s.status_code === "FINISHED";
    }, { every: 3000, timeoutMs: 5 * 60 * 1000 });
    const pub = await api(graph(ctx.cfg, `${igId}/media_publish`), { method: "POST", token: ctx.token, json: { creation_id: container.id } });
    const info = await api(graph(ctx.cfg, `${pub.id}?fields=permalink`), { token: ctx.token }).catch(() => ({}));
    return { url: info.permalink };
  }
};
