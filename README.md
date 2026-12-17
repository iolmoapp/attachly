# Attachly

Tag already-attached files, images, message quotes, and folders with `@` and neutral grey inline pills in the [Paseo](https://paseo.sh) composer (replacing Paseo's native `@` directory lookup), quote selected message text with **Add to chat**, and attach folders by full path via right-click or drag-and-drop from the native Files tab.

![Attachly Hero](assets/hero.png)

## Features

- **Tag attached items with `@`:** Typing `@` in the composer lists only files, images, message quotes, and folders already attached to the current draft, eliminating root/workspace directory noise while leaving `/` slash commands untouched.
- **Neutral grey inline mention pills:** Confirmed `@` tags render as light/dark-adaptive neutral grey pills inside both the live composer and sent user message bubbles, with atomic `Backspace`/`Delete`, `←`/`→` skipping, click-to-snap, Undo/Redo, automatic cleanup of every inline pill when its attachment is deleted, and canonical plain-text copy/submit.
- **Select text → Add to chat:** Highlight any text in an assistant or user message to pop up **Add to chat**, attaching the snippet as a deduplicated quote chip (**Assistant quote** / **User quote**) that is also taggable with `@` and routes cleanly to the active pane's composer.
- **Smart filtering & disambiguation:** Fuzzy-match by name, quote text, path, or `#N` index (`@#2`), navigate with `↑`/`↓`/`Enter`/`Tab`/`Esc`, and automatically disambiguate duplicate filenames.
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
