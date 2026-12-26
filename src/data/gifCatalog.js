/**
 * Built-in animated GIF catalog (inlined via Vite from src/assets/gifs/*.gif so offline/zero-key
 * GIFs always work) + live KLIPY (Discord/Tenor successor) and GIPHY integration with Trending,
 * Search, Categories, and Pagination.
 *
 * Site-wide keys can be injected at build time via `VITE_KLIPY_API_KEY` or `VITE_GIPHY_API_KEY`
 * (e.g., GitHub Actions Secrets), and individual users can override them in User Settings.
 */

const inlineGifModules = import.meta.glob("../assets/gifs/*.gif", {
  eager: true,
  query: "?inline",
  import: "default",
});

function gifAsset(id) {
  return inlineGifModules[`../assets/gifs/${id}.gif`] || `/gifs/${id}.gif`;
}

export function decodeKeyBlob(blob) {
  if (!blob || !Array.isArray(blob.m) || !Array.isArray(blob.p) || blob.m.length === 0 || blob.p.length === 0) {
    return "";
  }
  const bytes = new Uint8Array(blob.p.length);
  for (let i = 0; i < blob.p.length; i++) {
    bytes[i] = (blob.p[i] ^ blob.m[i % blob.m.length]) & 0xff;
  }
  return new TextDecoder().decode(bytes).trim();
}

export const SITE_DEFAULT_GIF_CONFIG = (() => {
  const klipyKey = typeof __CC_KLIPY_BLOB__ !== "undefined" ? decodeKeyBlob(__CC_KLIPY_BLOB__) : "";
  const giphyKey = typeof __CC_GIPHY_BLOB__ !== "undefined" ? decodeKeyBlob(__CC_GIPHY_BLOB__) : "";
  if (klipyKey) return { provider: "klipy", apiKey: klipyKey, isSiteDefault: true };
  if (giphyKey) return { provider: "giphy", apiKey: giphyKey, isSiteDefault: true };
  return { provider: "klipy", apiKey: "", isSiteDefault: false };
})();

export function resolveActiveGifConfig(userConfig) {
  if (userConfig?.apiKey && userConfig.apiKey.trim()) {
    return {
      provider: userConfig.provider === "giphy" ? "giphy" : "klipy",
      apiKey: userConfig.apiKey.trim(),
      isSiteDefault: false,
    };
  }
  return SITE_DEFAULT_GIF_CONFIG;
}

export const GIF_CATEGORIES = [
  { id: "trending", label: "Trending", query: "" },
  { id: "favorites", label: "Favorites", query: "" },
  { id: "reactions", label: "Reactions", query: "reaction" },
  { id: "haha", label: "Haha", query: "laughing" },
  { id: "party", label: "Hype & W", query: "celebrate party" },
  { id: "mindblown", label: "Mind Blown", query: "mind blown" },
  { id: "crypto", label: "Crypto & Dev", query: "hacker coding" },
  { id: "builtin", label: "Built-In", query: "" },
];

export const BUILTIN_GIFS = [
  { id: "locked-in", title: "E2EE Locked", url: gifAsset("locked-in"), previewUrl: gifAsset("locked-in"), category: "crypto", tags: ["pgp", "gpg", "lock", "encrypted", "secure", "e2ee", "crypto"] },
  { id: "verified", title: "PGP Verified", url: gifAsset("verified"), previewUrl: gifAsset("verified"), category: "crypto", tags: ["pgp", "verified", "signature", "trust", "shield", "key"] },
  { id: "hackerman", title: "Encrypting...", url: gifAsset("hackerman"), previewUrl: gifAsset("hackerman"), category: "crypto", tags: ["hacker", "matrix", "code", "encrypt", "terminal", "dev"] },
  { id: "mind-blown", title: "Mind Blown", url: gifAsset("mind-blown"), previewUrl: gifAsset("mind-blown"), category: "mindblown", tags: ["wow", "mind", "blown", "explosion", "shocked", "omg"] },
  { id: "party-time", title: "Party Time!", url: gifAsset("party-time"), previewUrl: gifAsset("party-time"), category: "party", tags: ["party", "celebrate", "confetti", "disco", "yay", "hype"] },
  { id: "gg", title: "GG Well Played", url: gifAsset("gg"), previewUrl: gifAsset("gg"), category: "party", tags: ["gg", "game", "win", "gaming", "arcade", "wp"] },
  { id: "fire", title: "Absolutely Lit", url: gifAsset("fire"), previewUrl: gifAsset("fire"), category: "party", tags: ["fire", "lit", "flame", "hot", "awesome", "epic"] },
  { id: "ship-it", title: "Ship It!", url: gifAsset("ship-it"), previewUrl: gifAsset("ship-it"), category: "crypto", tags: ["ship", "rocket", "launch", "deploy", "release", "dev"] },
  { id: "approved", title: "LGTM Approved", url: gifAsset("approved"), previewUrl: gifAsset("approved"), category: "reactions", tags: ["lgtm", "approved", "check", "yes", "nice", "good"] },
  { id: "coffee", title: "BRB Coffee", url: gifAsset("coffee"), previewUrl: gifAsset("coffee"), category: "reactions", tags: ["coffee", "afk", "brb", "mug", "chill", "morning"] },
  { id: "wave", title: "Hey There!", url: gifAsset("wave"), previewUrl: gifAsset("wave"), category: "reactions", tags: ["hi", "hello", "hey", "wave", "welcome", "greet"] },
  { id: "thinking", title: "Hmmm...", url: gifAsset("thinking"), previewUrl: gifAsset("thinking"), category: "reactions", tags: ["think", "hmm", "curious", "question", "gear", "wonder"] },
  { id: "big-w", title: "Massive W", url: gifAsset("big-w"), previewUrl: gifAsset("big-w"), category: "party", tags: ["win", "w", "trophy", "gold", "champion", "victory"] },
  { id: "vibe", title: "Vibing", url: gifAsset("vibe"), previewUrl: gifAsset("vibe"), category: "haha", tags: ["vibe", "music", "equalizer", "chill", "beats", "voice"] },
  { id: "popcorn", title: "Grab Popcorn", url: gifAsset("popcorn"), previewUrl: gifAsset("popcorn"), category: "haha", tags: ["popcorn", "drama", "watching", "movie", "tea"] },
  { id: "rip", title: "R.I.P.", url: gifAsset("rip"), previewUrl: gifAsset("rip"), category: "reactions", tags: ["rip", "ghost", "oof", "f", "dead", "fail"] },
];

const BY_ID = new Map(BUILTIN_GIFS.map((g) => [g.id, g]));

export function resolveGifSrc(gif) {
  if (!gif) return "";
  if (gif.gifId && BY_ID.has(gif.gifId)) return BY_ID.get(gif.gifId).url;
  return gif.url || "";
}

export function parseKlipyResponse(data) {
  const results = Array.isArray(data?.results) ? data.results : [];
  const items = results
    .map((r) => {
      const fmts = r?.media_formats || {};
      const fullUrl = fmts.gif?.url || fmts.mediumgif?.url || fmts.tinygif?.url || "";
      const previewUrl = fmts.tinygif?.url || fmts.nanogif?.url || fmts.mediumgif?.url || fullUrl;
      return {
        id: "klipy-" + (r.id || Math.random().toString(36).slice(2)),
        title: r.content_description || r.title || "KLIPY GIF",
        url: fullUrl,
        previewUrl,
        category: "remote",
        provider: "klipy",
        tags: Array.isArray(r.tags) ? r.tags : [],
      };
    })
    .filter((g) => !!g.url);
  return { items, nextCursor: data?.next ? String(data.next) : "" };
}

export function parseGiphyResponse(data, currentOffset = 0, limit = 24) {
  const list = Array.isArray(data?.data) ? data.data : [];
  const items = list
    .map((g) => {
      const imgs = g?.images || {};
      const fullUrl = imgs.fixed_height?.url || imgs.downsized_medium?.url || imgs.original?.url || "";
      const previewUrl = imgs.fixed_width_small?.url || imgs.fixed_height_small?.url || fullUrl;
      return {
        id: "giphy-" + (g.id || Math.random().toString(36).slice(2)),
        title: g.title || "GIPHY GIF",
        url: fullUrl,
        previewUrl,
        category: "remote",
        provider: "giphy",
        tags: [],
      };
    })
    .filter((g) => !!g.url);
  const totalCount = data?.pagination?.total_count || 0;
  const nextOff = currentOffset + list.length;
  const nextCursor = list.length >= limit && nextOff < totalCount ? String(nextOff) : "";
  return { items, nextCursor };
}

export async function fetchLiveGifs({ query = "", provider = "klipy", apiKey = "", cursor = "", limit = 24, signal }) {
  const key = String(apiKey || "").trim();
  if (!key) return { items: [], nextCursor: "" };
  const q = String(query || "").trim();

  if (provider === "giphy") {
    const offset = /^\d+$/.test(String(cursor)) ? parseInt(cursor, 10) : 0;
    const base = q
      ? `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}&limit=${limit}&offset=${offset}&rating=pg-13`
      : `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(key)}&limit=${limit}&offset=${offset}&rating=pg-13`;
    const res = await fetch(base, { signal });
    if (!res.ok) throw new Error(`GIPHY API returned HTTP ${res.status}`);
    const data = await res.json();
    return parseGiphyResponse(data, offset, limit);
  }

  // KLIPY (Tenor v2 compatible endpoint: https://api.klipy.com/v2/featured & /v2/search)
  const posPart = cursor ? `&pos=${encodeURIComponent(cursor)}` : "";
  const url = q
    ? `https://api.klipy.com/v2/search?key=${encodeURIComponent(key)}&q=${encodeURIComponent(q)}&limit=${limit}&media_filter=tinygif,gif&contentfilter=medium${posPart}`
    : `https://api.klipy.com/v2/featured?key=${encodeURIComponent(key)}&limit=${limit}&media_filter=tinygif,gif&contentfilter=medium${posPart}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`KLIPY API returned HTTP ${res.status}`);
  const data = await res.json();
  return parseKlipyResponse(data);
}
