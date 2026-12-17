Attachly upgrades Paseo's chat composer, message view, and native Files tab in three ways: typing `@` in the composer suggests only files, images, quotes, and folders already attached to the current draft and renders them as neutral grey inline pills; selecting text in any assistant or user message shows an **Add to chat** button that attaches a numbered quote chip referenced concisely with `@quote-1`, `@quote-2`, and so on; and folders in the Files tab can be attached to chat by full path without reading or injecting their contents.

## Tagging attached items with `@` and inline pills

In the chat composer, typing `@` replaces Paseo's default workspace directory lookup with a picker showing only the attachments on the current draft (images, uploaded files, workspace files, folders, message quotes, and plugin attachments).

- Items are ordered from `#1` at the top down to the most recently attached item at the bottom (closest to the composer and highlighted first).
- Filter options by file name, quote reference (`@quote-1`), quote text, path, or 1-based `#` index (for example `@#2`).
- Navigate and confirm with `ArrowUp`, `ArrowDown`, `Enter`, `Tab`, or `Escape`, or click an item directly.
- When multiple attachments share the same filename, Attachly disambiguates labels automatically using parent path segments or `#N` indices.
- On desktop and web, confirmed `@` tags render as neutral grey inline pills inside both the live composer and sent user message bubbles, adapting automatically to light and dark themes.
- Inline pills behave atomically and stay intact even when you type directly before an existing `@` pill: a single `Backspace` or `Delete` removes the whole pill, `ArrowLeft` and `ArrowRight` skip cleanly over pills, `Cmd/Ctrl+Z` undoes edits atomically, deleting an attachment automatically removes every inline tag pill referencing it from the composer text (and updates any remaining disambiguated duplicates), and copying or submitting preserves canonical plain-text `@` tokens.
- Slash commands starting with `/` continue to work normally without interference.

## Quoting message text with Add to chat

On desktop and web, highlighting text inside any assistant reply or user message displays a floating **Add to chat** button anchored cleanly above or below the selection without overlapping other selection toolbars.

- Clicking **Add to chat** attaches the selected snippet to the active pane's composer as a numbered quote chip (`Quote #1 · …`, labeled **Assistant quote** or **User quote**), clears the selection, and focuses the composer.
- Repeating **Add to chat** on already-quoted identical text deduplicates the attachment instead of adding duplicates.
- Tagging a quote with `@` inserts a concise reference pill (`@quote-1`, `@quote-2`, ...) with a hover tooltip showing the quote preview, pointing clearly to the numbered quote attachment without repeating the quoted text a second time in the model context.
- Routing targets the visible interactive composer in the same pane directly via the live DOM and React tree, avoiding hidden retained tabs and working immediately across split panes and reloads.

## Attaching folders & preserving chips across reloads and forks

Folders in Paseo's native Files tab can be attached directly to the current chat draft:

- **Right-click menu:** Adds an **Add to chat** option to folder context menus in the Files tab.
- **Drag and drop:** On desktop and web, dragging a folder from the Files tab onto the chat area attaches it using Paseo's workspace-file drag payload.
- **Path-only reference:** Attaching a folder inserts only the resolved full folder path (displayed with a folder icon chip) and never enumerates or injects folder contents into the prompt.
- **Reload & fork recovery:** Because Paseo persists appended text attachments inside `providerPromptText` rather than on wire `user_message` rows, Attachly reconstructs workspace file, folder, and quoted-message chips on sent user messages so they render as structured attachment cards (with Folder / Quote icons and inline pills) instead of flattening into raw text after reloads or native forks (such as Forkly).

## Setup

No accounts, API keys, or external tools are required. Requires Paseo 0.21.5 or later on both daemon and app. Works on macOS, Linux, Windows, and web; inline composer pills, text-selection quoting, and HTML5 drag-and-drop folder attachment apply to desktop and web, while right-click/context-menu folder attachment and `@` attachment tagging work across supported platforms.

## Data, permissions, and limits

Attachly runs locally with zero external runtime dependencies and makes no outbound network requests.

- **Client behavior:** Intercepts composer autocomplete, web composer text input, sent user message bubbles and text, attachment labels, and Files tab row/context-menu components via `react/jsx-runtime`, and installs a document-level selection listener on desktop and web that resolves the active pane's composer via its DOM input element and React fiber.
- **Local storage:** Stores recently attached folder paths (up to 200 entries under `attachly.attachedFolders.v1`) and quoted message metadata (title, source, and preview up to 240 characters, up to 200 entries under `attachly.quotedMessages.v1`) in browser `localStorage` (falling back to `sessionStorage`) so folder and quote chips keep their icons and labels across reloads; workspace root paths are read from `client.paseo.workspaces.list()`.
- **Read-only timeline attachment recovery:** The `attachly.message_attachments` server RPC opens `$PASEO_HOME/paseo.db` in read-only mode (via Node's built-in `node:sqlite`) to inspect active `user_message` rows for the requested agent, parse appended `Workspace file:` / `Quoted from ...` blocks from `providerPromptText` (or legacy flattened message text), and run read-only `statSync` directory checks on extracted workspace paths so folder chips retain their folder icon after reloads and forks. Attachly never modifies `paseo.db` or any workspace files.
- **Bundled preview assets:** The server handler reads `paseo-plugin.json`, `package.json`, `OVERVIEW.md`, and `assets/*.png` from the plugin's own directory (using `PASEO_HOME/config.json` to locate the directory when needed) to display the showcase in **Settings → Plugins → Attachly**.
- **Prompt data:** Only the attachment tags, concise `@quote-N` references, quoted snippets, and full folder paths you explicitly add to a message are sent to the active agent provider when you submit that message.
