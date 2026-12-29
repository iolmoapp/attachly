import { Platform } from "react-native";

const STYLE_ELEMENT_ID = "attachly-inline-styles-v1";
const THEME_ATTR = "data-attachly-theme";

const ATTACHLY_CSS = `
.attachly-editor {
  position: relative;
  width: 100%;
  box-sizing: border-box;
  outline: none;
  border: 0;
  margin: 0;
  background: transparent;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
  cursor: text;
  scrollbar-gutter: stable;
  -webkit-user-modify: read-write;
}

.attachly-editor[data-editable="false"] {
  cursor: default;
  -webkit-user-modify: read-only;
}

.attachly-editor[data-empty="true"]::before {
  content: attr(data-placeholder);
  color: var(--attachly-placeholder, #8e8e93);
  pointer-events: none;
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: none;
  -webkit-user-select: none;
}

.attachly-pill {
  display: inline-block;
  vertical-align: baseline;
  font-family: var(--paseo-mono-font, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace);
  font-size: 0.91em;
  font-weight: 500;
  line-height: 1.3;
  padding: 1px 7px;
  margin: 0 1px;
  border-radius: 6px;
  border: 1px solid transparent;
  max-width: 100%;
  overflow: clip;
  text-overflow: ellipsis;
  white-space: nowrap;
  box-sizing: border-box;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.attachly-editor .attachly-pill {
  user-select: none;
  -webkit-user-select: none;
  cursor: pointer;
}

.attachly-message-pill {
  user-select: text;
  -webkit-user-select: text;
  cursor: default;
}

/* Dark theme — neutral grey accents across all pill tones */
.attachly-pill--file,
.attachly-pill--directory,
.attachly-pill--quote,
.attachly-pill--plugin {
  background-color: rgba(148, 163, 184, 0.13);
  border-color: rgba(148, 163, 184, 0.35);
  color: #cbd5e1;
}

/* Light theme overrides */
:root[${THEME_ATTR}="light"] .attachly-pill--file,
:root[${THEME_ATTR}="light"] .attachly-pill--directory,
:root[${THEME_ATTR}="light"] .attachly-pill--quote,
:root[${THEME_ATTR}="light"] .attachly-pill--plugin {
  background-color: rgba(100, 116, 139, 0.10);
  border-color: rgba(100, 116, 139, 0.35);
  color: #475569;
}

/* Floating message selection "Add to chat" button */
.attachly-selection-popover {
  position: fixed;
  z-index: 2147483640;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border-radius: 9px;
  border: 1px solid var(--colors-border, rgba(255, 255, 255, 0.14));
  background: var(--colors-surface1, rgba(24, 24, 27, 0.96));
  color: var(--colors-foreground, #f4f4f5);
  font-family: var(--paseo-ui-font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.2;
  letter-spacing: -0.005em;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42), 0 1px 2px rgba(0, 0, 0, 0.25);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  cursor: pointer;
  pointer-events: auto;
  user-select: none;
  -webkit-user-select: none;
  white-space: nowrap;
  transition: opacity 100ms ease, transform 100ms ease, background-color 100ms ease, border-color 100ms ease;
}

.attachly-selection-popover svg,
.attachly-selection-popover span {
  pointer-events: none;
}

.attachly-selection-popover:hover {
  background: var(--colors-surface2, rgba(39, 39, 42, 0.98));
  border-color: rgba(148, 163, 184, 0.45);
}

.attachly-selection-popover:active {
  transform: translateY(0.5px) scale(0.985);
}

.attachly-selection-popover svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: #cbd5e1;
}

:root[${THEME_ATTR}="light"] .attachly-selection-popover {
  background: var(--colors-surface1, rgba(255, 255, 255, 0.98));
  color: var(--colors-foreground, #18181b);
  border-color: var(--colors-border, rgba(0, 0, 0, 0.12));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14), 0 1px 2px rgba(0, 0, 0, 0.08);
}

:root[${THEME_ATTR}="light"] .attachly-selection-popover:hover {
  background: var(--colors-surface2, #f4f4f5);
  border-color: rgba(100, 116, 139, 0.45);
}

:root[${THEME_ATTR}="light"] .attachly-selection-popover svg {
  color: #475569;
}

/* Paseo tab drag-to-composer drop highlight & floating ghost badge */
[data-attachly-drop-active="true"] {
  outline: 2px solid var(--colors-accent, #60a5fa) !important;
  outline-offset: 2px;
  border-radius: 14px;
  transition: outline-color 100ms ease;
}

.attachly-drag-ghost {
  position: fixed;
  z-index: 2147483645;
  display: none;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--colors-accent, rgba(96, 165, 250, 0.55));
  background: var(--colors-surface1, rgba(24, 24, 27, 0.96));
  color: var(--colors-foreground, #f4f4f5);
  font-family: var(--paseo-ui-font, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
  white-space: nowrap;
}

:root[${THEME_ATTR}="light"] .attachly-drag-ghost {
  background: var(--colors-surface1, rgba(255, 255, 255, 0.98));
  color: var(--colors-foreground, #18181b);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
}

/* Hide Paseo's split-pane preview & duplicate drag ghost while Attachly tab-drag-to-attach is active */
:root[data-attachly-tab-drag="true"] [data-testid="split-drop-preview"] {
  display: none !important;
}

:root[data-attachly-tab-over-composer="true"] [data-testid="workspace-tab-drag-ghost"] {
  opacity: 0 !important;
  pointer-events: none !important;
}

/* Style Paseo 0.23+ @ attachment pills with Attachly's crisp outline & neutral fill (matching mobile) */
[data-testid="prompt-token-pill"][data-token-kind="file"] {
  background-color: rgba(148, 163, 184, 0.16) !important;
  box-shadow: inset 0 0 0 1px rgba(148, 163, 184, 0.42) !important;
  color: #cbd5e1 !important;
  border-radius: 6px !important;
  padding-inline: 6px !important;
}

:root[${THEME_ATTR}="light"] [data-testid="prompt-token-pill"][data-token-kind="file"] {
  background-color: rgba(100, 116, 139, 0.12) !important;
  box-shadow: inset 0 0 0 1px rgba(100, 116, 139, 0.36) !important;
  color: #475569 !important;
}

/* Hide Paseo 0.23+ attachment type icons inside @ pills so only @text renders */
[data-testid="prompt-token-pill"][data-token-kind="file"] > span[aria-hidden] {
  display: none !important;
}

/* Make non-interactive plugin card text (e.g. Cleanly List, Table, Callout, Sources) selectable in chat */
[data-testid="agent-chat-scroll"] [dir="auto"],
[data-testid="agent-chat-scroll"] svg text {
  user-select: text !important;
  -webkit-user-select: text !important;
}

[data-testid="agent-chat-scroll"] :is(button, [role="button"], [role="menuitem"], [role="tab"], [data-testid="user-message-trailing-row"], [data-testid="composer-attachment-tray"]),
[data-testid="agent-chat-scroll"] :is(button, [role="button"], [role="menuitem"], [role="tab"], [data-testid="user-message-trailing-row"], [data-testid="composer-attachment-tray"]) [dir="auto"] {
  user-select: none !important;
  -webkit-user-select: none !important;
}
`;

function parseColorRgb(color: string): [number, number, number] | null {
  const rgbMatch = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(color);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  const hexMatch = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (hexMatch) {
    const hex = hexMatch[1]!;
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  return null;
}

function detectThemeMode(): "dark" | "light" {
  if (typeof document === "undefined" || typeof window === "undefined") return "dark";
  const surfaceToken = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue("--colors-surface0")
    .trim();
  if (surfaceToken) {
    const rgb = parseColorRgb(surfaceToken);
    if (rgb) {
      const luminance = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
      return luminance >= 128 ? "light" : "dark";
    }
  }
  for (const el of [document.documentElement, document.body]) {
    if (!el) continue;
    const bg = window.getComputedStyle(el).backgroundColor;
    if (!bg || bg === "transparent" || bg === "rgba(0, 0, 0, 0)") continue;
    const rgb = parseColorRgb(bg);
    if (rgb) {
      const luminance = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
      return luminance >= 128 ? "light" : "dark";
    }
  }
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function syncThemeAttribute(): void {
  if (typeof document === "undefined") return;
  const next = detectThemeMode();
  if (document.documentElement.getAttribute(THEME_ATTR) !== next) {
    document.documentElement.setAttribute(THEME_ATTR, next);
  }
}

export function installAttachlyStyles(): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined") {
    return () => {};
  }

  let styleEl = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = STYLE_ELEMENT_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = ATTACHLY_CSS;
  syncThemeAttribute();

  const observer =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver(() => syncThemeAttribute())
      : null;
  observer?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "class"],
  });
  if (document.body) {
    observer?.observe(document.body, {
      attributes: true,
      attributeFilter: ["style", "class"],
    });
  }

  const mediaQuery =
    typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: light)") : null;
  const handleMediaChange = () => syncThemeAttribute();
  mediaQuery?.addEventListener?.("change", handleMediaChange);

  return () => {
    observer?.disconnect();
    mediaQuery?.removeEventListener?.("change", handleMediaChange);
    const existing = document.getElementById(STYLE_ELEMENT_ID);
    existing?.remove();
    document.documentElement.removeAttribute(THEME_ATTR);
  };
}
