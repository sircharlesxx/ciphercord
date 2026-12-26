/**
 * Safe Discord-style Markdown rendering + HTML sanitization.
 * Uses the native Sanitizer API (`Element.prototype.setHTML`) when available,
 * with a code-split DOMPurify fallback matching Modern Web Guidance.
 */

let domPurifyPromise = null;

function loadDOMPurify() {
  domPurifyPromise ??= import("dompurify").then((mod) => mod.default ?? mod);
  return domPurifyPromise;
}

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Converts plain chat text into safe, Discord-flavored HTML (bold, italic,
 * strikethrough, inline code, fenced code blocks, blockquotes, links, mentions).
 */
export function renderDiscordMarkdownToHtml(rawText) {
  let s = escapeHtml(rawText || "");

  // Fenced code blocks ```lang\ncode\n```
  s = s.replace(/```(?:[a-zA-Z0-9_-]+\n)?([\s\S]*?)```/g, (_, code) => {
    return `<pre class="cc-code-block"><code>${code.trim()}</code></pre>`;
  });

  // Inline code `code`
  s = s.replace(/`([^`\n]+)`/g, '<code class="cc-inline-code">$1</code>');

  // Bold **text**
  s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");

  // Italic *text* or _text_
  s = s.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

  // Strikethrough ~~text~~
  s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");

  // Mentions @username
  s = s.replace(/(^|\s)(@[A-Za-z0-9_.-]{2,32})/g, '$1<span class="cc-mention">$2</span>');

  // Channel links #channel-name
  s = s.replace(/(^|\s)(#[a-z0-9-]{2,32})/g, '$1<span class="cc-channel-ref">$2</span>');

  // Safe https/http URLs
  s = s.replace(
    /\b(https?:\/\/[^\s<>"']+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>'
  );

  // Blockquotes (> text)
  s = s.replace(/^&gt;\s(.+)$/gm, '<blockquote class="cc-quote">$1</blockquote>');

  // Newlines outside pre blocks
  s = s.replace(/\n/g, "<br>");

  return s;
}

const ALLOWED_ELEMENTS = ["p", "br", "strong", "em", "del", "code", "pre", "blockquote", "a", "span"];
const ALLOWED_ATTRIBUTES = ["class", "href", "target", "rel"];

export async function safeSetHtml(el, html) {
  if (!el) return;
  if ("setHTML" in Element.prototype) {
    el.setHTML(html, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRIBUTES,
      },
    });
  } else {
    const DOMPurify = await loadDOMPurify();
    el.innerHTML = DOMPurify.sanitize(html, {
      ALLOWED_TAGS: [...ALLOWED_ELEMENTS, "#text"],
      ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      KEEP_CONTENT: false,
    });
  }
}

export function isGifUrl(text) {
  const trimmed = String(text || "").trim();
  return /^https?:\/\/[^\s]+\.(gif|webp)(\?[^\s]*)?$/i.test(trimmed);
}
