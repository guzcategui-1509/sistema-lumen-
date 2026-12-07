import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const files = [
  "index.html", "app.js", "styles.css", "config.js", "phase-reorder.js",
  "paid-media-workspace.js", "paid-media-workspace.css", "paid-media-admin.js", "paid-media-admin.css",
  "assets/lumen-logo.png",
];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function buildStaticWorkspace({ source, destination, excludedBrandIds }) {
  const ids = (excludedBrandIds ?? "").split(",").map(value => value.trim().toLowerCase());
  if (!ids.every(value => uuid.test(value))) {
    throw new Error("Set LUMEN_PAID_MEDIA_EXCLUDED_BRAND_IDS to the approved comma-separated list before deploying.");
  }
  await mkdir(destination);
  await mkdir(join(destination, "assets"));
  await Promise.all(files.map(file => copyFile(join(source, file), join(destination, file))));
  const config = { enabled: true, excludedBrandIds: [...new Set(ids)] };
  await writeFile(join(destination, "assets/lumen-paid-media-config.js"),
    `window.LUMEN_PAID_MEDIA_CONFIG = ${JSON.stringify(config)};\n`, { flag: "wx" });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const source = process.cwd();
  await buildStaticWorkspace({
    source, destination: join(source, "dist"),
    excludedBrandIds: process.env.LUMEN_PAID_MEDIA_EXCLUDED_BRAND_IDS,
  });
}
