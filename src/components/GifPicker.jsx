import { useState, useEffect, useCallback } from "react";
import { Star, Upload, Link2, Search, Sparkles, Loader2 } from "lucide-react";
import {
  BUILTIN_GIFS,
  GIF_CATEGORIES,
  fetchLiveGifs,
  resolveActiveGifConfig,
} from "../data/gifCatalog.js";

export default function GifPicker({
  popoverId,
  favoriteGifs,
  gifApiConfig,
  onSelectGif,
  onToggleFavorite,
  onUploadFile,
  onOpenGifSettings,
}) {
  const [category, setCategory] = useState("trending");
  const [query, setQuery] = useState("");
  const [urlInput, setUrlInput] = useState("");
  const [remoteGifs, setRemoteGifs] = useState([]);
  const [nextCursor, setNextCursor] = useState("");
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [remoteErr, setRemoteErr] = useState("");
  const [isOpen, setIsOpen] = useState(false);

  const activeCfg = resolveActiveGifConfig(gifApiConfig);
  const hasLiveApi = !!activeCfg.hasKey;
  const activeCatObj = GIF_CATEGORIES.find((c) => c.id === category) || GIF_CATEGORIES[0];
  const effectiveQuery = query.trim() || activeCatObj.query || "";
  const wantsRemote = hasLiveApi && category !== "favorites" && category !== "builtin";

  // Track popover open/close so we only fetch live GIFs when the user opens the picker
  useEffect(() => {
    const el = document.getElementById(popoverId);
    if (!el) return;
    const onToggle = (e) => {
      setIsOpen(e.newState === "open");
    };
    el.addEventListener("toggle", onToggle);
    return () => el.removeEventListener("toggle", onToggle);
  }, [popoverId]);

  useEffect(() => {
    if (!isOpen || !wantsRemote) {
      if (!wantsRemote) {
        setRemoteGifs([]);
        setNextCursor("");
        setRemoteErr("");
      }
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoadingRemote(true);
      setRemoteErr("");
      try {
        const res = await fetchLiveGifs({
          query: effectiveQuery,
          provider: activeCfg.provider,
          apiKey: activeCfg.apiKey,
          useSiteDefault: activeCfg.isSiteDefault,
          cursor: "",
          limit: 24,
          signal: controller.signal,
        });
        setRemoteGifs(res.items);
        setNextCursor(res.nextCursor);
      } catch (e) {
        if (e.name !== "AbortError") {
          setRemoteErr(e.message || "Could not fetch live GIFs");
        }
      } finally {
        setLoadingRemote(false);
      }
    }, query.trim() ? 320 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen, wantsRemote, effectiveQuery, activeCfg.provider, activeCfg.apiKey, activeCfg.isSiteDefault, query]);

  const handleLoadMore = useCallback(async () => {
    if (!nextCursor || loadingMore || !hasLiveApi) return;
    setLoadingMore(true);
    try {
      const res = await fetchLiveGifs({
        query: effectiveQuery,
        provider: activeCfg.provider,
        apiKey: activeCfg.apiKey,
        useSiteDefault: activeCfg.isSiteDefault,
        cursor: nextCursor,
        limit: 24,
      });
      setRemoteGifs((prev) => {
        const seen = new Set(prev.map((g) => g.url));
        return [...prev, ...res.items.filter((g) => !seen.has(g.url))];
      });
      setNextCursor(res.nextCursor);
    } catch (e) {
      setRemoteErr(e.message || "Could not load more GIFs");
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor, loadingMore, hasLiveApi, effectiveQuery, activeCfg.provider, activeCfg.apiKey, activeCfg.isSiteDefault]);

  const favMap = new Map((favoriteGifs || []).map((g) => [g.url, g]));

  const qLower = query.trim().toLowerCase();
  const localBase =
    category === "favorites"
      ? favoriteGifs || []
      : category === "trending" || category === "builtin"
      ? BUILTIN_GIFS
      : BUILTIN_GIFS.filter((g) => g.category === category);

  const filteredLocal = qLower
    ? (category === "favorites" ? favoriteGifs || [] : BUILTIN_GIFS).filter(
        (g) =>
          (g.title || "").toLowerCase().includes(qLower) ||
          (g.tags || []).some((t) => t.toLowerCase().includes(qLower))
      )
    : localBase;

  const shownGifs =
    category === "favorites" || category === "builtin"
      ? filteredLocal
      : wantsRemote && remoteGifs.length > 0
      ? remoteGifs
      : filteredLocal;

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

  const providerLabel = activeCfg.provider === "giphy" ? "GIPHY" : "KLIPY";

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
              placeholder={
                hasLiveApi
                  ? `Search ${providerLabel} GIFs...`
                  : "Search built-in GIFs (or connect KLIPY / GIPHY)..."
              }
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

        <div className="cc-picker-tabs">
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

        {!hasLiveApi && category !== "favorites" && category !== "builtin" ? (
          <button
            type="button"
            className="cc-row-between"
            style={{
              width: "100%",
              padding: "6px 10px",
              borderRadius: 6,
              border: "1px solid rgba(88, 101, 242, 0.35)",
              background: "rgba(88, 101, 242, 0.14)",
              color: "#d4dbff",
              fontSize: 11.5,
              textAlign: "left",
            }}
            onClick={() => {
              closePopover();
              onOpenGifSettings?.();
            }}
          >
            <span className="cc-row" style={{ gap: 6 }}>
              <Sparkles size={13} />
              <span>Want millions of live GIFs? Connect a free KLIPY or GIPHY key</span>
            </span>
            <strong style={{ color: "#fff" }}>Setup →</strong>
          </button>
        ) : null}
      </div>

      {loadingRemote ? (
        <div className="cc-row" style={{ padding: "8px 12px", fontSize: 12, color: "var(--text-muted)" }}>
          <Loader2 size={13} className="cc-spin" />
          <span>Loading live {providerLabel} GIFs...</span>
        </div>
      ) : null}
      {remoteErr ? (
        <div style={{ padding: "6px 12px", fontSize: 12, color: "var(--yellow)" }}>
          {providerLabel} error: {remoteErr} — showing built-in GIFs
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
                  <img src={gif.previewUrl || gif.url} alt={gif.title} loading="lazy" />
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

        {wantsRemote && nextCursor ? (
          <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "center", padding: "6px 0" }}>
            <button
              type="button"
              className="cc-btn secondary"
              style={{ fontSize: 12, padding: "6px 14px" }}
              disabled={loadingMore}
              onClick={handleLoadMore}
            >
              {loadingMore ? "Loading..." : `Load more from ${providerLabel}`}
            </button>
          </div>
        ) : null}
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
