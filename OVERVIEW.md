Attachly upgrades Paseo's chat composer, message view, and native Files tab in four ways: typing `@` in the composer suggests only files, images, quotes, and folders already attached to the current draft and renders them as neutral grey inline pills; dragging file or folder links directly out of assistant messages attaches them (preserving `#L4` / `#L10-L20` line selections); selecting text in any assistant or user message shows an **Add to chat** button that attaches a numbered quote chip referenced concisely with `@quote-1`, `@quote-2`, and so on; and folders in the Files tab can be attached to chat by full path without reading or injecting their contents.

## Tagging attached items with `@` and inline pills

In the chat composer, typing `@` replaces Paseo's default workspace directory lookup with a picker showing only the attachments on the current draft (images, uploaded files, workspace files and line ranges, folders, message quotes, and plugin attachments).

- Items are ordered from `#1` at the top down to the most recently attached item at the bottom (closest to the composer and highlighted first).
- Filter options by file name, line number, quote reference (`@quote-1`), quote text, path, or 1-based `#` index (for example `@#2`).
- Single-line workspace file attachments tag concisely as `@package.json:4`, line ranges as `@controller.tsx:10-20`, and whole files as `@package.json`.
- Navigate and confirm with `ArrowUp`, `ArrowDown`, `Enter`, `Tab`, or `Escape`, or click an item directly.
- When multiple attachments share the same filename, Attachly disambiguates labels automatically using parent path segments or `#N` indices.
- Confirmed `@` tags render as light/dark-adaptive neutral grey inline pills inside both the live composer and sent user message bubbles across desktop, web, iOS, and Android.
- Inline pills behave atomically and stay intact even when you type directly before an existing `@` pill: a single `Backspace` (desktop, web, and mobile) or `Delete` removes the whole pill, `ArrowLeft` and `ArrowRight` skip cleanly over pills on desktop/web, `Cmd/Ctrl+Z` undoes edits atomically, deleting an attachment automatically removes every inline tag pill referencing it from the composer text (and updates any remaining disambiguated duplicates), and copying or submitting preserves canonical plain-text `@` tokens.
- Compatible with other plugins that wrap `MessageInput` (such as Vocally) by unwrapping nested plugin prop bags and falling back to sibling composer attachment props.
- Slash commands starting with `/` continue to work normally without interference.

## Dragging assistant message file links into chat

On desktop and web, file and folder links rendered inside assistant messages (`file://`, `sandbox:/`, workspace-relative links, and tooltip-resolved inline file references) can be dragged directly onto the chat drop zone to attach them as native workspace file chips:

- Preserves single-line (`#L4`, `:4`) and multi-line (`#L10-L20`, `:10-20`) selections so you can tag the exact referenced line or range with `@` (for example `@package.json:4`).
- External web links (`https://`, `mailto:`, `#anchors`) remain untouched.

## Quoting message text with Add to chat

On desktop and web, highlighting text inside any assistant reply or user message displays a floating **Add to chat** button anchored cleanly above or below the selection without overlapping other selection toolbars.

- Clicking **Add to chat** attaches the selected snippet to the active pane's composer as a numbered quote chip (`Quote #1 · …`, labeled **Assistant quote** or **User quote**), clears the selection, and focuses the composer.
- Repeating **Add to chat** on already-quoted identical text deduplicates the attachment instead of adding duplicates.
- Tagging a quote with `@` inserts a concise reference pill (`@quote-1`, `@quote-2`, ...) with a hover tooltip showing the quote preview, pointing clearly to the numbered quote attachment without repeating the quoted text a second time in the model context.
- Routing targets the visible interactive composer in the same pane directly via the live DOM and React tree, avoiding hidden retained tabs and working immediately across split panes and reloads.

## Attaching folders & preserving chips across reloads, forks, rewinds, and harness changes

Folders in Paseo's native Files tab can be attached directly to the current chat draft:

- **Right-click menu:** Adds an **Add to chat** option to folder context menus in the Files tab.
- **Drag and drop:** On desktop and web, dragging a folder from the Files tab onto the chat area attaches it using Paseo's workspace-file drag payload.
- **Path-only reference:** Attaching a folder inserts only the resolved full folder path (displayed with a folder icon chip) and never enumerates or injects folder contents into the prompt.
- **Reload, fork, rewind & harness-change recovery:** Because Paseo persists appended text attachments inside `providerPromptText` (and prepends `<chat-history-summary>` on the first message after a harness switch) rather than on wire `user_message` rows, Attachly reconstructs workspace file, line-range, folder, and quoted-message chips on sent user messages (including mixed messages and post-switch turns), restores clean path/line/folder labels on native rewound chips, and supplies pre-switch attachment paths/quotes to the new harness on session open when Paseo's `<chat-history-summary>` omitted them.

## Setup

No accounts, API keys, or external tools are required. Requires Paseo 0.21.5 or later on both daemon and app. Works on macOS, Linux, Windows, web, iOS, and Android: `@` attachment tagging, inline composer and sent-message mention pills, atomic pill backspace, attachment chip recovery, and context-menu folder attachment work across desktop, web, and mobile, while draggable assistant file links, text-selection quoting, and HTML5/OS drag-and-drop apply to desktop and web.

## Data, permissions, and limits

Attachly runs locally with zero external runtime dependencies and makes no outbound network requests.

- **Client behavior:** Intercepts composer autocomplete, web and native mobile composer text inputs, sent user message bubbles and text, attachment chips and labels, assistant file-link provider/markdown link components, and Files tab row/context-menu components via `react/jsx-runtime`, and installs a document-level selection listener on desktop and web that resolves the active pane's composer via its DOM input element and React fiber.
- **Local storage:** Stores recently attached folder paths (up to 200 entries under `attachly.attachedFolders.v1`) and quoted message metadata (title, source, and preview up to 240 characters, up to 200 entries under `attachly.quotedMessages.v1`) in browser `localStorage` (falling back to `sessionStorage`) so folder and quote chips keep their icons and labels across reloads; workspace root paths are read from `client.paseo.workspaces.list()`.
- **Read-only timeline attachment recovery & harness-switch hook:** The `attachly.message_attachments` server RPC and an `agent.open.before` lifecycle hook open `$PASEO_HOME/paseo.db` in read-only mode (via Node's built-in `node:sqlite`) to inspect active `user_message` rows for the requested agent, parse appended `Workspace file:` / `Quoted from ...` blocks from `providerPromptText` (stripping any leading `<chat-history-summary>` handoff prefix) or legacy flattened text, and run read-only `statSync` directory checks on extracted workspace paths so folder chips retain their folder icon. On interactive post-switch session opens (`active_segment_start_seq > 0`), `agent.open.before` appends a bounded `<attachly-switch-attachments>` summary of pre-switch attachments to `appendSystemPrompt` (skipped when a scoped context block such as `<forkly-active-context>` is already present). Attachly never modifies `paseo.db` or any workspace files.
- **Bundled preview assets:** The server handler reads `paseo-plugin.json`, `package.json`, `OVERVIEW.md`, and `assets/*.png` from the plugin's own directory (using `PASEO_HOME/config.json` to locate the directory when needed) to display the showcase in **Settings → Plugins → Attachly**.
- **Prompt data:** Only the attachment tags, concise `@quote-N` references, quoted snippets, dragged file/line references, and full folder paths you explicitly add to a message (plus bounded pre-switch attachment references across a harness switch) are sent to the active agent provider.
