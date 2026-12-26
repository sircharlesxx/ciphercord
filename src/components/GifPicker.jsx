import { useState, useEffect } from "react";
import { Star, Upload, Link2, Search } from "lucide-react";
import { BUILTIN_GIFS, GIF_CATEGORIES, searchRemoteGifs } from "../data/gifCatalog.js";

export default function GifPicker({
  popoverId,
  favoriteGifs,
  gifApiConfig,
  onSelectGif,
  onToggleFavorite,
  onUploadFile,
}) {
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [urlInput, setUrlInput] = useState("");
  const [remoteGifs, setRemoteGifs] = useState([]);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const [remoteErr, setRemoteErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    const q = query.trim();
    if (!q || !gifApiConfig?.apiKey) {
      setRemoteGifs([]);
      setRemoteErr("");
      return;
    }
    const timer = setTimeout(async () => {
      setSearchingRemote(true);
      setRemoteErr("");
      try {
        const res = await searchRemoteGifs({
          query: q,
          provider: gifApiConfig.provider || "tenor",
          apiKey: gifApiConfig.apiKey,
        });
        if (!cancelled) setRemoteGifs(res);
      } catch (e) {
        if (!cancelled) setRemoteErr(e.message || "Search failed");
      } finally {
        if (!cancelled) setSearchingRemote(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, gifApiConfig]);

  const favMap = new Map((favoriteGifs || []).map((g) => [g.url, g]));

  const qLower = query.trim().toLowerCase();
  const baseList =
    category === "favorites"
      ? favoriteGifs || []
      : BUILTIN_GIFS.filter((g) => category === "all" || g.category === category);

  const filteredLocal = qLower
    ? baseList.filter(
        (g) =>
          g.title.toLowerCase().includes(qLower) ||
          (g.tags || []).some((t) => t.toLowerCase().includes(qLower))
      )
    : baseList;

  const shownGifs = remoteGifs.length > 0 ? [...remoteGifs, ...filteredLocal] : filteredLocal;

  function closePopover() {
    const el = document.getElementById(popoverId);
    if (el && typeof el.hidePopover === "function") {
      try {
        el.hidePopover();
      } catch (_) {}
    }
  }

  function handleSendUrl(e) {
    e.preventDefault();
    const u = urlInput.trim();
    if (!/^https?:\/\//i.test(u)) return;
    onSelectGif({ url: u, title: "Linked GIF", isDataUrl: false });
    setUrlInput("");
    closePopover();
  }

  return (
    <div id={popoverId} popover="auto" className="cc-popover cc-gif-popover">
      <div className="cc-picker-head">
        <div className="cc-row" style={{ gap: 6 }}>
          <div style={{ position: "relative", flex: 1 }}>
            <Search
              size={14}
              style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)", color: "var(--text-muted)" }}
            />
            <input
              type="search"
              className="cc-input"
              style={{ paddingLeft: 30, paddingTop: 6, paddingBottom: 6, fontSize: 13 }}
              placeholder={gifApiConfig?.apiKey ? `Search built-in + ${gifApiConfig.provider || "Tenor"} GIFs...` : "Search GIFs (pgp, fire, gg, ship, party)..."}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <label
            className="cc-btn secondary"
            style={{ padding: "6px 10px", fontSize: 12, cursor: "pointer" }}
            title="Encrypt & send a local .gif file directly over P2P"
          >
            <Upload size={13} />
            <span>Upload</span>
            <input
              type="file"
              accept="image/gif,image/webp,image/png,image/jpeg"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  onUploadFile(file);
                  closePopover();
                }
                e.target.value = "";
              }}
            />
          </label>
        </div>

        <div className="cc-picker-tabs cc-scroll">
          {GIF_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className={`cc-tab-pill${category === cat.id ? " active" : ""}`}
              onClick={() => setCategory(cat.id)}
            >
              {cat.label}
              {cat.id === "favorites" && favoriteGifs?.length ? ` (${favoriteGifs.length})` : ""}
            </button>
          ))}
        </div>
      </div>

      {searchingRemote ? (
        <div style={{ padding: "6px 12px", fontSize: 12, color: "var(--text-muted)" }}>
          Searching remote GIFs...
        </div>
      ) : null}
      {remoteErr ? (
        <div style={{ padding: "6px 12px", fontSize: 12, color: "var(--yellow)" }}>
          Remote GIF search: {remoteErr}
        </div>
      ) : null}

      <div className="cc-gif-grid cc-scroll">
        {shownGifs.length === 0 ? (
          <div style={{ gridColumn: "1 / -1", padding: 24, textAlign: "center", color: "var(--text-muted)", fontSize: 13 }}>
            {category === "favorites"
              ? "Star any GIF to save it to your Favorites."
              : "No GIFs match that filter. Try pasting a GIF URL below or uploading a local .gif!"}
          </div>
        ) : (
          shownGifs.map((gif) => {
            const isFav = favMap.has(gif.url);
            return (
              <div key={gif.id || gif.url} className="cc-gif-tile">
                <button
                  type="button"
                  style={{ width: "100%", height: "100%", padding: 0, border: "none", background: "transparent" }}
                  onClick={() => {
                    const isBuiltin = gif.category !== "remote" && !gif.url.startsWith("http");
                    onSelectGif(
                      isBuiltin
                        ? { gifId: gif.id, title: gif.title, isDataUrl: false }
                        : { url: gif.url, title: gif.title, isDataUrl: false }
                    );
                    closePopover();
                  }}
                >
                  <img src={gif.url} alt={gif.title} loading="lazy" />
                  <span className="cc-gif-tile-label">{gif.title}</span>
                </button>
                <button
                  type="button"
                  className={`cc-gif-star${isFav ? " active" : ""}`}
                  title={isFav ? "Remove from Favorites" : "Favorite GIF"}
                  aria-label={isFav ? "Remove from Favorites" : "Favorite GIF"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFavorite(gif);
                  }}
                >
                  <Star size={13} fill={isFav ? "currentColor" : "none"} />
                </button>
              </div>
            );
          })
        )}
      </div>

      <form className="cc-gif-footer" onSubmit={handleSendUrl}>
        <Link2 size={14} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
        <input
          type="url"
          className="cc-input"
          style={{ padding: "5px 8px", fontSize: 12 }}
          placeholder="Or paste any GIF / image URL (encrypted inside PGP)..."
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
        />
        <button type="submit" className="cc-btn primary" style={{ padding: "5px 10px", fontSize: 12 }}>
          Send
        </button>
      </form>
    </div>
  );
}
