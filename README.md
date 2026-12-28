# Attachly

Tag already-attached files, images, message quotes, and folders with `@` and neutral grey inline pills in the [Paseo](https://paseo.sh) composer (replacing Paseo's native `@` directory lookup), drag assistant message file links (including `#L4` / `#L10-L20` line selections) directly into chat, quote selected message text with **Add to chat** using concise `@quote-N` references, attach folders by full path via right-click or drag-and-drop from the native Files tab, and preserve chips cleanly across reloads, forks, rewinds, and harness changes.

![Attachly Hero](assets/hero.png)

## Features

- **Tag attached items with `@`:** Typing `@` in the composer lists only files, images, workspace files/line ranges, message quotes, and folders already attached to the current draft (`#1` at top down to newest at bottom, closest to the composer), eliminating root/workspace directory noise while leaving `/` slash commands untouched.
- **Drag assistant message file links → chat:** Drag any file or folder link from an assistant reply (`file://`, `sandbox:/`, workspace-relative, or hover-resolved inline paths) straight into chat to attach it as a native workspace file chip—preserving single-line (`@package.json:4`) and line-range (`@controller.tsx:10-20`) references while leaving external web links untouched.
- **Neutral grey inline mention pills (desktop, web & mobile):** Confirmed `@` tags render as light/dark-adaptive neutral grey pills inside both the live composer and sent user message bubbles on macOS, Linux, Windows, web, iOS, and Android, stay intact even when typing directly before `@`, support atomic `Backspace` (and `Delete`, `←`/`→` skipping, click-to-snap, Undo/Redo on desktop/web), automatic cleanup when an attachment is removed, and canonical plain-text copy/submit.
- **Select text → Add to chat (`@quote-N`):** Highlight any text in an assistant or user message to pop up **Add to chat**, attaching a numbered, deduplicated quote chip (`Quote #1 · …`, **Assistant quote** / **User quote**). Tagging it with `@` inserts a concise `@quote-1` pill (with hover preview tooltip) instead of duplicating the quoted text in the prompt context.
- **Fork, rewind & harness-change proof:** Reconstructs workspace file, line-range, folder, and quote chips from Paseo's stored `providerPromptText` (including post-switch messages carrying `<chat-history-summary>`), preserves path/line/folder labels on native rewound chips, and supplies omitted pre-switch attachment references to the new harness via a read-only `agent.open.before` hook.
- **Right-click or drag folders → chat:** Adds **Add to chat** to folder context menus and enables drag-and-drop for folders in Paseo's native Files tab (desktop/web), attaching only the full folder path without ever dumping folder contents.

![Message Quotes](assets/quotes.png)

![Folder Attach](assets/folders.png)

![Before and After](assets/before-after.png)

## Requirements

- Paseo `>=0.21.5` (daemon & app)
- Zero external runtime dependencies

## Installation

Install from the Paseo plugin registry:

```bash
paseo plugin add iolmoapp/attachly
```

Or install directly from GitHub:

```bash
paseo plugin add git:iolmoapp/attachly
```

## Development

```bash
npm install
npm run typecheck
npm test
```

## License

MIT — see [LICENSE](LICENSE).
