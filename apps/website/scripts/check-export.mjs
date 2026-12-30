import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

const output = new URL("../out/", import.meta.url);
const prefix = `${process.env.SITE_BASE_PATH ?? ""}/`;
const paths = new Set(await readdir(output, { recursive: true }));

// Only the landing page, Next's error documents and their static assets belong online.
const pages = [...paths].filter((path) => path.endsWith(".html")).sort();
assert.deepEqual(pages, ["404.html", "_not-found.html", "index.html"]);
for (const path of paths) {
  assert(!path.startsWith("api/"), `Unexpected API export: ${path}`);
}

const html = await readFile(new URL("index.html", output), "utf8");
for (const match of html.matchAll(/(?:href|src)="(?<url>[^"]+)"/gu)) {
  const { url } = match.groups;
  if (url.startsWith("#")) {
    assert(html.includes(`id="${url.slice(1)}"`), `Broken link: ${url}`);
  } else if (!url.startsWith("https://")) {
    assert(url.startsWith(prefix), `Asset outside the site: ${url}`);
    assert(paths.has(url.slice(prefix.length)), `Missing asset: ${url}`);
  }
}
