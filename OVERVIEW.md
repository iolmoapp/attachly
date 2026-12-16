Attachly upgrades Paseo's chat composer and native Files tab in two ways: typing `@` in the composer suggests only files, images, and folders already attached to the current draft, and folders in the Files tab can be attached to chat by full path without reading or injecting their contents.

## Tagging attached files with `@`

In the chat composer, typing `@` replaces Paseo's default workspace directory lookup with a picker showing only the attachments on the current draft (images, uploaded files, workspace files, folders, and plugin attachments).

- Filter options by file name, path, or 1-based `#` index (for example `@#2`).
- Navigate and confirm with `ArrowUp`, `ArrowDown`, `Enter`, `Tab`, or `Escape`, or click an item directly.
- When multiple attachments share the same filename, Attachly disambiguates labels automatically using parent path segments or `#N` indices.
- Slash commands starting with `/` continue to work normally without interference.

## Attaching folders from the Files tab

Folders in Paseo's native Files tab can be attached directly to the current chat draft:

- **Right-click menu:** Adds an **Add to chat** option to folder context menus in the Files tab.
- **Drag and drop:** On desktop and web, dragging a folder from the Files tab onto the chat area attaches it using Paseo's workspace-file drag payload.
- **Path-only reference:** Attaching a folder inserts only the resolved full folder path (displayed with a folder icon chip) and never enumerates or injects folder contents into the prompt.

## Setup

No accounts, API keys, or external tools are required. Requires Paseo 0.21.5 or later on both daemon and app. Works on macOS, Linux, Windows, and web; drag-and-drop folder attachment applies to desktop and web where HTML5 drag events are supported, while right-click/context-menu folder attachment and `@` attachment tagging work across supported platforms.

## Data, permissions, and limits

Attachly runs locally with zero external runtime dependencies and makes no outbound network requests.

- **Client behavior:** Intercepts composer autocomplete, attachment chips, and Files tab row/context-menu components via `react/jsx-runtime` to render attachment-scoped `@` suggestions and folder actions.
- **Local storage:** Stores the list of recently attached folder paths (up to 200 entries) in browser `sessionStorage` under `attachly.attachedFolders.v1` so folder chips keep their folder icon within the session; workspace root paths are read from `client.paseo.workspaces.list()`.
- **Bundled preview assets:** The server handler reads `paseo-plugin.json`, `package.json`, `OVERVIEW.md`, and `assets/*.png` from the plugin's own directory to display the showcase in **Settings → Plugins → Attachly**.
- **Prompt data:** Only the attachment tags and full folder paths you explicitly add to a message are sent to the active agent provider when you submit that message.
