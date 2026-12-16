import { api, postForm } from "../lib/oauth.js";
import { creds, redirectUri, expiresAt, need, fileBody } from "./util.js";

const keys = (cfg) => creds(cfg, "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET");
const version = (cfg) => cfg.env.LINKEDIN_VERSION || "202510";
// LinkedIn wertet diese Zeichen im Beitragstext als Formatierung; sie müssen maskiert werden.
const escapeText = (s) => s.replace(/[\\|{}@\[\]()<>#*_~]/g, (c) => "\\" + c);

const headers = (ctx) => ({ "LinkedIn-Version": version(ctx.cfg), "X-Restli-Protocol-Version": "2.0.0" });

export default {
  id: "linkedin",
  name: "LinkedIn",
  limit: 3000,
  // Für persönliche Profile stellt LinkedIn keine Statistik-Schnittstelle bereit.
  statsUnavailable: true,
  configured: (cfg) => keys(cfg).every(Boolean),

  authUrl({ cfg, state }) {
    return "https://www.linkedin.com/oauth/v2/authorization?" + new URLSearchParams({
      response_type: "code", client_id: keys(cfg)[0], redirect_uri: redirectUri(cfg, "linkedin"), state, scope: "openid profile w_member_social"
    });
  },

  async exchange({ cfg, code }) {
    const [client_id, client_secret] = keys(cfg);
    const t = await postForm("https://www.linkedin.com/oauth/v2/accessToken", {
      grant_type: "authorization_code", code, redirect_uri: redirectUri(cfg, "linkedin"), client_id, client_secret
    });
    const me = await api("https://api.linkedin.com/v2/userinfo", { token: t.access_token });
    return {
      tokens: { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: expiresAt(t.expires_in) },
      handle: me.name || "LinkedIn",
      meta: { author: `urn:li:person:${me.sub}` }
    };
  },

  async publish(ctx, post) {
    const { author } = ctx.meta;
    const body = {
      author, commentary: escapeText(post.caption), visibility: "PUBLIC", lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false,
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] }
    };
    if (post.file) {
      need(post.file.kind === "image", "Video-Upload für LinkedIn ist noch nicht eingebaut (nur Bilder und Text)");
      const init = await api("https://api.linkedin.com/rest/images?action=initializeUpload", {
        method: "POST", token: ctx.token, headers: headers(ctx), json: { initializeUploadRequest: { owner: author } }
      });
      const { uploadUrl, image } = init.value;
      await api(uploadUrl, {
        method: "PUT", token: ctx.token, raw: true, body: fileBody(post.file.path), duplex: "half",
        headers: { "Content-Type": "application/octet-stream", "Content-Length": String(post.file.size) }
      });
      body.content = { media: { id: image } };
    }
    const res = await api("https://api.linkedin.com/rest/posts", { method: "POST", token: ctx.token, headers: headers(ctx), json: body, raw: true });
    const urn = res.headers.get("x-restli-id");
    return { url: urn ? `https://www.linkedin.com/feed/update/${urn}` : undefined };
  }
};
