/**
 * Built-in animated GIF catalog (inlined via Vite from src/assets/gifs/*.gif so every
 * GIF loads with zero HTTP requests, zero broken links, and works on any subpath / offline)
 * + optional live Tenor/Giphy API search.
 */

const inlineGifModules = import.meta.glob("../assets/gifs/*.gif", {
  eager: true,
  query: "?inline",
  import: "default",
});

function gifAsset(id) {
  return inlineGifModules[`../assets/gifs/${id}.gif`] || `/gifs/${id}.gif`;
}

export const GIF_CATEGORIES = [
  { id: "all", label: "Trending" },
  { id: "favorites", label: "Favorites" },
  { id: "crypto", label: "Crypto & PGP" },
  { id: "reactions", label: "Reactions" },
  { id: "party", label: "Hype & W" },
  { id: "dev", label: "Coding & Chill" },
];

export const BUILTIN_GIFS = [
  { id: "locked-in", title: "E2EE Locked", url: gifAsset("locked-in"), category: "crypto", tags: ["pgp", "gpg", "lock", "encrypted", "secure", "e2ee", "crypto"] },
  { id: "verified", title: "PGP Verified", url: gifAsset("verified"), category: "crypto", tags: ["pgp", "verified", "signature", "trust", "shield", "key"] },
  { id: "hackerman", title: "Encrypting...", url: gifAsset("hackerman"), category: "crypto", tags: ["hacker", "matrix", "code", "encrypt", "terminal", "dev"] },
  { id: "mind-blown", title: "Mind Blown", url: gifAsset("mind-blown"), category: "reactions", tags: ["wow", "mind", "blown", "explosion", "shocked", "omg"] },
  { id: "party-time", title: "Party Time!", url: gifAsset("party-time"), category: "party", tags: ["party", "celebrate", "confetti", "disco", "yay", "hype"] },
  { id: "gg", title: "GG Well Played", url: gifAsset("gg"), category: "party", tags: ["gg", "game", "win", "gaming", "arcade", "wp"] },
  { id: "fire", title: "Absolutely Lit", url: gifAsset("fire"), category: "party", tags: ["fire", "lit", "flame", "hot", "awesome", "epic"] },
  { id: "ship-it", title: "Ship It!", url: gifAsset("ship-it"), category: "dev", tags: ["ship", "rocket", "launch", "deploy", "release", "dev"] },
  { id: "approved", title: "LGTM Approved", url: gifAsset("approved"), category: "dev", tags: ["lgtm", "approved", "check", "yes", "nice", "good"] },
  { id: "coffee", title: "BRB Coffee", url: gifAsset("coffee"), category: "dev", tags: ["coffee", "afk", "brb", "mug", "chill", "morning"] },
  { id: "wave", title: "Hey There!", url: gifAsset("wave"), category: "reactions", tags: ["hi", "hello", "hey", "wave", "welcome", "greet"] },
  { id: "thinking", title: "Hmmm...", url: gifAsset("thinking"), category: "reactions", tags: ["think", "hmm", "curious", "question", "gear", "wonder"] },
  { id: "big-w", title: "Massive W", url: gifAsset("big-w"), category: "party", tags: ["win", "w", "trophy", "gold", "champion", "victory"] },
  { id: "vibe", title: "Vibing", url: gifAsset("vibe"), category: "dev", tags: ["vibe", "music", "equalizer", "chill", "beats", "voice"] },
  { id: "popcorn", title: "Grab Popcorn", url: gifAsset("popcorn"), category: "reactions", tags: ["popcorn", "drama", "watching", "movie", "tea"] },
  { id: "rip", title: "R.I.P.", url: gifAsset("rip"), category: "reactions", tags: ["rip", "ghost", "oof", "f", "dead", "fail"] },
];

const BY_ID = new Map(BUILTIN_GIFS.map((g) => [g.id, g]));

export function resolveGifSrc(gif) {
  if (!gif) return "";
  if (gif.gifId && BY_ID.has(gif.gifId)) return BY_ID.get(gif.gifId).url;
  return gif.url || "";
}

export async function searchRemoteGifs({ query, provider, apiKey }) {
  const q = String(query || "").trim();
  if (!q || !apiKey) return [];

  if (provider === "giphy") {
    const res = await fetch(
      `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(q)}&limit=12&rating=pg-13`
    );
    if (!res.ok) throw new Error(`Giphy returned ${res.status}`);
    const data = await res.json();
    return (data.data || [])
      .map((g) => ({
        id: "giphy-" + g.id,
        title: g.title || q,
        url: g.images?.fixed_height?.url || g.images?.original?.url,
        category: "remote",
        tags: [q],
      }))
      .filter((g) => !!g.url);
  }

  const res = await fetch(
    `https://tenor.googleapis.com/v2/search?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(q)}&limit=12&media_filter=gif,tinygif`
  );
  if (!res.ok) throw new Error(`Tenor returned ${res.status}`);
  const data = await res.json();
  return (data.results || [])
    .map((g) => ({
      id: "tenor-" + g.id,
      title: g.content_description || q,
      url: g.media_formats?.tinygif?.url || g.media_formats?.gif?.url,
      category: "remote",
      tags: [q],
    }))
    .filter((g) => !!g.url);
}
