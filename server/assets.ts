import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface ListingAssetsPayload {
  iconUri: string | null;
  media: Array<{ id: string; title: string; caption: string; uri: string }>;
  overview: string;
  version: string;
  description: string;
}

let cachedAssets: ListingAssetsPayload | null = null;

async function findPluginRoot(): Promise<string | null> {
  const candidates: string[] = [process.cwd()];
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(here, path.resolve(here, ".."), path.resolve(here, "../.."));
  } catch {
    // Ignore when bundled without file URL.
  }

  const home = process.env.PASEO_HOME ?? path.join(homedir(), ".paseo");

  try {
    const cfg = JSON.parse(await readFile(path.join(home, "config.json"), "utf8")) as {
      plugins?: Record<string, { path?: string; directory?: string; source?: string }>;
    };
    const entry = cfg.plugins?.attachly;
    if (entry?.path) candidates.push(entry.path);
    if (entry?.directory) candidates.push(entry.directory);
    if (entry?.source && path.isAbsolute(entry.source)) candidates.push(entry.source);
  } catch {
    // Ignore config read failures.
  }

  const managedDir = path.join(home, "plugins", "attachly");
  if (existsSync(managedDir)) {
    try {
      const subdirs = await readdir(managedDir, { withFileTypes: true });
      for (const sub of subdirs) {
        if (!sub.isDirectory()) continue;
        candidates.push(
          path.join(managedDir, sub.name, "checkout"),
          path.join(managedDir, sub.name, "node_modules", "attachly"),
          path.join(managedDir, sub.name),
        );
      }
    } catch {
      // Ignore unreadable managed dir.
    }
  }

  for (const dir of candidates) {
    if (existsSync(path.join(dir, "paseo-plugin.json")) && existsSync(path.join(dir, "assets"))) {
      return dir;
    }
  }
  return null;
}

async function readPngDataUri(filePath: string): Promise<string | null> {
  if (!existsSync(filePath)) return null;
  const bytes = await readFile(filePath);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

export async function getListingAssets(): Promise<ListingAssetsPayload> {
  if (cachedAssets) return cachedAssets;

  const root = await findPluginRoot();
  if (!root) {
    return {
      iconUri: null,
      media: [],
      overview: "",
      version: "0.2.1",
      description:
        "Tag already-attached files with @ and neutral grey inline pills in the composer, quote selected message text with Add to chat, and attach folders by full path via right-click or drag-and-drop from the native Files tab.",
    };
  }

  const [iconUri, heroUri, quotesUri, foldersUri, beforeAfterUri, overview, manifestRaw, pkgRaw] =
    await Promise.all([
      readPngDataUri(path.join(root, "assets", "icon.png")),
      readPngDataUri(path.join(root, "assets", "hero.png")),
      readPngDataUri(path.join(root, "assets", "quotes.png")),
      readPngDataUri(path.join(root, "assets", "folders.png")),
      readPngDataUri(path.join(root, "assets", "before-after.png")),
      readFile(path.join(root, "OVERVIEW.md"), "utf8").catch(() => ""),
      readFile(path.join(root, "paseo-plugin.json"), "utf8").catch(() => "{}"),
      readFile(path.join(root, "package.json"), "utf8").catch(() => "{}"),
    ]);

  const manifest = JSON.parse(manifestRaw) as { description?: string };
  const pkg = JSON.parse(pkgRaw) as { version?: string; description?: string };

  const media: ListingAssetsPayload["media"] = [];
  if (heroUri) {
    media.push({
      id: "hero",
      title: "@ File Tags",
      caption:
        "Type @ in the composer to tag attached files, images, quotes, and folders as neutral grey inline pills — replacing Paseo's native directory list.",
      uri: heroUri,
    });
  }
  if (quotesUri) {
    media.push({
      id: "quotes",
      title: "Message Quotes",
      caption:
        "Highlight any assistant or user message text and click Add to chat to attach a deduplicated quote chip that can also be referenced inline with @.",
      uri: quotesUri,
    });
  }
  if (foldersUri) {
    media.push({
      id: "folders",
      title: "Folder Attach",
      caption:
        "Right-click or drag any folder from Paseo's native Files tab to attach its full path as a Folder chip without injecting folder contents.",
      uri: foldersUri,
    });
  }
  if (beforeAfterUri) {
    media.push({
      id: "before-after",
      title: "Before & After",
      caption:
        "Replaces @ directory noise with neutral grey inline pills, one-click message quoting, and full-path folder attachment.",
      uri: beforeAfterUri,
    });
  }

  cachedAssets = {
    iconUri,
    media,
    overview,
    version: pkg.version ?? "0.2.1",
    description: manifest.description ?? pkg.description ?? "",
  };
  return cachedAssets;
}
