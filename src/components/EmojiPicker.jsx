const EMOJIS = [
  "😀", "😂", "🤣", "😎", "🥳", "🤯", "🤔",
  "🔥", "💯", "🚀", "🔐", "🔑", "🛡️", "⚡",
  "👍", "👎", "👏", "🙌", "🤝", "✌️", "👀",
  "❤️", "💜", "💚", "💀", "👻", "🎉", "🏆",
  "🍿", "☕", "💻", "📡", "🛰️", "🧠", "✨",
];

export default function EmojiPicker({ popoverId, onSelectEmoji }) {
  function pick(emoji) {
    onSelectEmoji(emoji);
    const el = document.getElementById(popoverId);
    if (el && typeof el.hidePopover === "function") {
      try {
        el.hidePopover();
      } catch (_) {}
    }
  }

  return (
    <div id={popoverId} popover="auto" className="cc-popover cc-emoji-popover">
      <div className="cc-picker-head" style={{ padding: "8px 12px" }}>
        <span className="cc-label">Quick Emoji</span>
      </div>
      <div className="cc-emoji-grid cc-scroll">
        {EMOJIS.map((em) => (
          <button key={em} type="button" className="cc-emoji-btn" onClick={() => pick(em)}>
            {em}
          </button>
        ))}
      </div>
    </div>
  );
}
