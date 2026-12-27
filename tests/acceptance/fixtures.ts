import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import sharp from "sharp";
import { PublicIndexSchema, type Config, type PhotoRow } from "../../src/core/index.ts";
import { loadConfig } from "../../src/core/node.ts";
import type { Viewport } from "./measure.ts";

export const product = { id: "local-coat", name: "朝霧のコート" };
export const lastProduct = { id: "local-scarf", name: "夕凪のマフラー" };

export async function setup(dir: string): Promise<Config> {
  await mkdir(dir);
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify({
    dataRoot: "data", photoRoot: "photos", cacheRoot: ".cache", outputRoot: "dist",
    base: "/", listMax: 48, largeMax: 96,
  }));
  const config = await loadConfig(path);
  const data = config.dataRoot;
  await mkdir(config.photoRoot);
  await mkdir(join(data, "photos"), { recursive: true });
  await mkdir(join(data, "products"));
  await writeFile(join(data, "categories.json"), JSON.stringify({ outfit: "衣装" }));
  await writeFile(join(data, "terms.json"), "{}");
  for (const { id, name } of [product, lastProduct]) {
    await writeFile(join(data, "products", id + ".json"), JSON.stringify({
      id, name, originalName: name, category: "outfit", shop: "", aliases: [],
    }));
  }
  return config;
}

export function png(background: "red" | "blue") {
  return sharp({ create: { width: 144, height: 96, channels: 3, background } }).png().toBuffer();
}

// 試料はタブ・引用符・改行を含まない。
export async function table(config: Config, file: string, rows: PhotoRow[]) {
  const columns = ["image", "products", "tags", "caption", "thumbnail", "alt"];
  const lines = rows.map(row => columns.map(key => row[key] ?? "").join("\t"));
  await writeFile(join(config.dataRoot, "photos", file), [columns.join("\t"), ...lines, ""].join("\n"));
}

export async function published(config: Config) {
  const json = await readFile(join(config.outputRoot, "photos.json"), "utf8");
  return PublicIndexSchema.parse(JSON.parse(json)).photos;
}

export async function withPage(url: string, check: (page: Page) => Promise<void>, viewport?: Viewport) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport });
    try {
      page.setDefaultTimeout(10_000);
      assert.ok((await page.goto(url))?.ok(), url);
      const actual = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      console.log("Chromium", browser.version(), actual);
      if (viewport) assert.deepEqual(actual, viewport);
      await check(page);
    } finally {
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
