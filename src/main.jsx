import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/discord.css";
import App from "./App.jsx";

// Conditionally load Popover polyfill only when native support is missing (Modern Web Guidance)
if (typeof HTMLElement !== "undefined" && !Object.hasOwn(HTMLElement.prototype, "popover")) {
  import("@oddbird/popover-polyfill");
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);
