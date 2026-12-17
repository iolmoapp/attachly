# Attachly

Tag already-attached files, images, message quotes, and folders with `@` and neutral grey inline pills in the [Paseo](https://paseo.sh) composer (replacing Paseo's native `@` directory lookup), quote selected message text with **Add to chat** using concise `@quote-N` references, attach folders by full path via right-click or drag-and-drop from the native Files tab, and preserve folder and quote attachments cleanly across reloads and forks.

![Attachly Hero](assets/hero.png)

## Features

- **Tag attached items with `@`:** Typing `@` in the composer lists only files, images, message quotes, and folders already attached to the current draft (`#1` at top down to newest at bottom, closest to the composer), eliminating root/workspace directory noise while leaving `/` slash commands untouched.
- **Neutral grey inline mention pills:** Confirmed `@` tags render as light/dark-adaptive neutral grey pills inside both the live composer and sent user message bubbles, stay intact even when typing directly before `@`, support atomic `Backspace`/`Delete`, `←`/`→` skipping, click-to-snap, Undo/Redo, automatic cleanup when an attachment is removed, and canonical plain-text copy/submit.
- **Select text → Add to chat (`@quote-N`):** Highlight any text in an assistant or user message to pop up **Add to chat**, attaching a numbered, deduplicated quote chip (`Quote #1 · …`, **Assistant quote** / **User quote**). Tagging it with `@` inserts a concise `@quote-1` pill (with hover preview tooltip) instead of duplicating the quoted text in the prompt context.
- **Reload & fork attachment preservation:** Reconstructs workspace folder, file, and message quote attachment chips on sent user messages from Paseo's stored `providerPromptText` (read-only), preventing folder and quote attachments from flattening into plain text after reloads or forks with Forkly.
- **Smart filtering & disambiguation:** Fuzzy-match by name, `@quote-N`, quote text, path, or `#N` index (`@#2`), navigate with `↑`/`↓`/`Enter`/`Tab`/`Esc`, and automatically disambiguate duplicate filenames.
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
