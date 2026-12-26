import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { build, preview, type AstroInlineConfig } from "astro";
import sharp from "sharp";
import type { PublicIndex } from "../../src/core/index.ts";
import { photoId } from "../../src/core/node.ts";

const base = "/album/";
export const coat = {
  id: "local-coat", name: "コート <紺> & 🪡", count: 3, category: "wear", shop: "星の店",
  url: "https://shop.invalid/coat",
};
export const pin = { id: "local-pin", name: "ピン", count: 2, category: "parts", shop: "" };
export const other = { ...pin, id: "local-other", count: 1 };
export const bell = { ...pin, id: "local-bell", name: "鈴", count: 1 };
export const term = "夜光糸";
export const tag = "[[" + term + "]]";
export const winter = "冬 + 白 & 青❄️";

export const index: PublicIndex = {
  categories: { wear: "衣装", parts: "小物" },
  terms: { [term]: "光る <糸> & 🌙" },
  products: [coat, pin, other, bell],
  photos: Array.from({ length: 50 }, (_, i) => ({
    id: photoId(i + ".png"),
    images: {
      list: { path: base + "images/mini.png", width: 320, height: 200 },
      large: { path: base + "images/full.png", width: 960, height: 600 },
    },
    products: i === 0 ? [coat.id, other.id] : i === 24 ? [coat.id, pin.id]
      : i === 49 ? [coat.id, pin.id, bell.id] : [],
    unknownProducts: i === 0 ? ["自作 <星>"] : [],
    tags: i === 0 ? [tag] : i === 24 ? [tag, winter] : i === 49 ? [winter] : [],
    caption: i === 0 ? "冬 <海> & 🌙 " + tag + " [[未登録]] [[途中" : "",
    alt: i === 0 ? "" : "試着 " + (i + 1),
  })),
};

export async function serve(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "wardrobe-gallery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
  // Astro がページとスクリプトを同じ root から解決できるようにする。
  for (const dir of ["tests/gallery/pages", "src/gallery", "src/core", "src/search"]) {
    await cp(dir, join(root, dir), { recursive: true });
  }
  const config: AstroInlineConfig = {
    root, base, srcDir: "./tests/gallery", configFile: false, logLevel: "error",
    vite: { cacheDir: join(root, "vite") },
    cacheDir: "./cache", outDir: "./dist", server: { host: "127.0.0.1", port: 0 },
  };
  await mkdir(join(root, "public/images"), { recursive: true });
  await writeFile(join(root, "public/photos.json"), JSON.stringify(index));
  for (const image of Object.values(index.photos[0].images)) {
    const { width, height, path } = image;
    await sharp({ create: { width, height, channels: 3, background: "#b9d6ea" } })
      .png().toFile(join(root, "public", path.slice(base.length)));
  }
  await build(config);
  const server = await preview(config);
  t.after(() => server.stop());
  return "http://127.0.0.1:" + server.port + base;
}
