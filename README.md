# Attachly

Tag already-attached files, images, and folders with `@` in the [Paseo](https://paseo.sh) composer (replacing Paseo's native `@` directory lookup) and attach folders by full path via right-click or drag-and-drop from the native Files tab.

![Attachly Hero](assets/hero.png)

## Features

- **Tag attached files with `@`:** Typing `@` in the composer lists only files, images, and folders already attached to the current draft, eliminating root/workspace directory noise while leaving `/` slash commands untouched.
- **Smart filtering & disambiguation:** Fuzzy-match by name, path, or `#N` index (`@#2`), navigate with `↑`/`↓`/`Enter`/`Tab`/`Esc`, and automatically disambiguate duplicate filenames.
- **Right-click folder → Add to chat:** Adds **Add to chat** to folder context menus in Paseo's native Files tab.
- **Drag folder → chat:** Drag any folder from the native Files tab directly into the composer (desktop/web) to attach it with a folder icon chip.
- **Path-only folder chips:** Attaches only the full folder path and never enumerates or dumps folder contents into your prompt.

![Folder Attach](assets/folders.png)

![Before and After](assets/before-after.png)

## Requirements

- Paseo `>=0.21.5` (daemon & app)
- Zero external runtime dependencies

## Installation

Install directly from GitHub:

```bash
paseo plugin add git:iolmoapp/attachly
```

Or once listed in the Paseo plugin registry:

```bash
paseo plugin add iolmoapp/attachly
```

## Development

```bash
npm install
npm run typecheck
npm test
```

## License

MIT — see [LICENSE](LICENSE).
