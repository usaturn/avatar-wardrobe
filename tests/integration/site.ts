import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import type { TestContext } from "node:test";
import type { Browser } from "playwright";
import { PublicIndexSchema, type Config, type Photo } from "../../src/core/index.ts";
import { readSnapshot } from "../../src/data/index.ts";

const types = new Map(Object.entries({
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json",
  ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
}));

export async function files(root: string) {
  const result = new Map<string, Buffer>();
  for (const item of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (item.isDirectory()) continue;
    assert.ok(item.isFile());
    const path = join(item.parentPath, item.name);
    result.set(path.slice(root.length + 1), await readFile(path));
  }
  return result;
}

async function serve(config: Config, site: Map<string, Buffer>) {
  const server = createServer((req, res) => {
    const url = (req.url ?? "").split("?")[0];
    const name = url === config.base ? "index.html" : url.slice(config.base.length);
    const bytes = site.get(name);
    if (req.method !== "GET" || !url.startsWith(config.base) || !bytes) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": types.get(extname(name))! }).end(bytes);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    url: "http://127.0.0.1:" + address.port + config.base,
    close: () => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

export async function checkSite(t: TestContext, browser: Browser, config: Config, expected: Photo) {
  const { data } = await readSnapshot(config);
  const site = await files(config.outputRoot);
  const server = await serve(config, site);
  try {
    const index = PublicIndexSchema.parse(await (await fetch(server.url + "photos.json")).json());
    assert.equal(index.photos.length, data.photos.length);
    const photo = index.photos.find(p => p.id === expected.id)!;
    assert.equal(photo.caption, expected.caption);
    assert.deepEqual(photo.tags, expected.tags);
    assert.deepEqual(photo.products, expected.products);
    const product = index.products.find(p => photo.products.includes(p.id) && p.count === 1)!;
    const images = new Set(index.photos.flatMap(p => Object.values(p.images).map(image => {
      assert.ok(image.path.startsWith(config.base + "images/"));
      return image.path.slice(config.base.length);
    })));
    const assets = [...site.keys()].filter(name => /^_astro\/[^/]+\.(js|css)$/.test(name));
    assert.deepEqual(new Set(site.keys()), new Set(["index.html", "photos.json", ...assets, ...images]));
    for (const [name, bytes] of site) {
      if (images.has(name)) continue;
      for (const value of [config.dataRoot, config.photoRoot, config.cacheRoot, ...data.photos.map(p => p.image)]) {
        assert.ok(!bytes.includes(value), name);
      }
    }
    assert.equal((await fetch(server.url + "api/state")).status, 404);

    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(8000);
      const loaded = new Set<string>();
      page.on("response", r => { if (r.ok()) loaded.add(r.url()); });
      await page.goto(server.url);
      const cards = page.locator("article");
      await cards.first().waitFor();
      assert.equal(await cards.count(), data.photos.length);
      for (const ext of [".css", ".js"]) {
        assert.ok(assets.some(name => name.endsWith(ext) && loaded.has(server.url + name)));
      }
      await page.getByRole("searchbox").fill(product.name);
      assert.equal(await cards.count(), 1);
      await page.reload();
      await cards.waitFor();
      assert.equal(await cards.count(), 1);
      assert.ok((await cards.innerText()).includes(expected.caption));
      for (const kind of ["list", "large"] as const) {
        const image = page.locator(kind === "list" ? "article img" : "dialog img");
        await image.evaluate(img => (img as HTMLImageElement).decode());
        assert.equal(await image.getAttribute("src"), photo.images[kind].path);
        if (kind === "list") await image.click();
      }
      await page.close();
    }
    t.diagnostic(`${config.base} HTTP 1280・390px 閲覧・検索・拡大成功、写真 ${index.photos.length}、` +
      `HTML 1 JSON 1 CSS ${assets.filter(x => x.endsWith(".css")).length} ` +
      `JS ${assets.filter(x => x.endsWith(".js")).length} 画像 ${images.size}`);
  } finally {
    await server.close();
  }
}
