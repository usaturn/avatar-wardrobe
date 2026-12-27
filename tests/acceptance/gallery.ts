import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import type { Page } from "playwright";
import sharp from "sharp";
import { buildSite } from "../../src/build/index.ts";
import type { Config } from "../../src/core/index.ts";
import { photoId } from "../../src/core/node.ts";
import { files } from "../integration/site.ts";
import { lastProduct, png, product, published, table, withPage } from "./fixtures.ts";
import type { Viewport } from "./measure.ts";

const tag = "海辺";
const sizes = { list: { width: 48, height: 32 }, large: { width: 96, height: 64 } };

export async function buildGallery(config: Config) {
  // 位置はすべて1始まり。検索・公開処理を通す前に期待する順序と該当集合を決める。
  const positions = { product: [1, 25, 49, 4999], tag: [25, 50, 4999], both: [25, 4999], last: [5000] };
  const red = 25;
  const photos = Array.from({ length: 5000 }, (_, i) => {
    const n = i + 1;
    const image = `photo-${n}.png`;
    const products = positions.last.includes(n) ? [lastProduct.id] : positions.product.includes(n) ? [product.id] : [];
    return { image, id: photoId(image), alt: `試料${n}`, products, tags: positions.tag.includes(n) ? [tag] : [] };
  });
  console.log("入力 PNG 144×96", photos.length, "枚", { red, listMax: config.listMax, largeMax: config.largeMax });
  console.log("期待する位置", positions);
  const rows = photos.map(({ image, alt, products, tags }) =>
    ({ image, alt, products: products.join("|"), tags: tags.join("|") }));
  await table(config, "2026-12.tsv", rows.slice(0, 2500));
  await table(config, "2026-11.tsv", rows.slice(2500));
  const bluePng = await png("blue");
  const redPng = await png("red");
  for (const [i, photo] of photos.entries()) {
    await writeFile(join(config.photoRoot, photo.image), i + 1 === red ? redPng : bluePng);
  }
  await buildSite(config);
  return { photos, positions, red };
}

type Expected = Awaited<ReturnType<typeof buildGallery>>;

function color([r, g, b]: number[]) {
  if (r > g && r > b) return "red";
  if (b > r && b > g) return "blue";
  throw Error(`想定外の画素 RGB(${r}, ${g}, ${b})`);
}

export async function inspect(config: Config, expected: Expected) {
  const site = await files(config.outputRoot);
  const bytes = [...site.values()].reduce((sum, data) => sum + data.length, 0);
  const images = new Map<string, { width: number; height: number; color: string }>();
  for (const [path, buffer] of site) {
    if (!path.startsWith("images/")) continue;
    const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
    images.set("/" + path, { width: info.width, height: info.height, color: color([...data.subarray(0, 3)]) });
  }
  console.log("outputRoot", bytes, "bytes", site.size, "ファイル、公開画像", images.size, [...images.values()]);
  assert.equal(images.size, 4);

  const photos = await published(config);
  const unique = new Set(photos.map(p => p.id)).size;
  console.log("公開写真", photos.length, "固有 ID", unique);
  assert.equal(photos.length, expected.photos.length);
  assert.equal(unique, expected.photos.length);
  for (const [i, { id, alt, products, unknownProducts, tags, images: paths }] of photos.entries()) {
    const { image, ...entry } = expected.photos[i];
    assert.deepEqual({ id, alt, products, tags, unknownProducts }, { ...entry, unknownProducts: [] });
    for (const kind of ["list", "large"] as const) {
      const { path, width, height } = paths[kind];
      assert.deepEqual({ alt, kind, width, height, actual: images.get(path) }, {
        alt, kind, ...sizes[kind], actual: { ...sizes[kind], color: i + 1 === expected.red ? "red" : "blue" },
      });
    }
  }
  console.log("全件の順序・商品・タグと画像の参照が一致。末尾限定商品", photos.at(-1)!.alt);
}

async function checkZoom(page: Page, config: Config, expected: Expected) {
  const selected = expected.photos[expected.red - 1];
  await page.locator("article img").nth(expected.red - 1).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  const image = dialog.locator("img");
  await image.waitFor();
  const { rgb, ...shown } = await image.evaluate(async element => {
    const img = element as HTMLImageElement;
    await img.decode();
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    return {
      alt: img.alt, path: img.getAttribute("src"), width: img.naturalWidth, height: img.naturalHeight,
      rgb: [...ctx.getImageData(0, 0, 1, 1).data],
    };
  });
  const actual = { ...shown, color: color(rgb) };
  console.log("拡大", actual);
  const photos = await published(config);
  const path = photos.find(p => p.id === selected.id)!.images.large.path;
  assert.notEqual(path, photos.find(p => p.id === expected.photos[0].id)!.images.large.path);
  assert.deepEqual(actual, { alt: selected.alt, path, ...sizes.large, color: "red" });
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await dialog.waitFor({ state: "hidden" });
}

async function checkGallery(page: Page, config: Config, expected: Expected) {
  const { photos, positions } = expected;
  const cards = page.locator("article");
  const query = page.getByRole("searchbox", { name: "商品名" });
  async function checkCards(name: string, alts: string[], total = alts.length) {
    const count = await page.getByRole("status").innerText();
    const visible = await cards.locator("img").evaluateAll(images => images.map(img => img.getAttribute("alt")));
    console.log(name, count, "描画", visible.length, visible.length > 4 ? [visible[0], "…", visible.at(-1)] : visible);
    assert.equal(count, total + "枚の写真");
    assert.equal(await cards.count(), alts.length);
    assert.deepEqual(visible, alts);
  }

  await cards.first().waitFor();
  await checkCards("初回", photos.slice(0, 24).map(p => p.alt), photos.length);
  await cards.nth(23).evaluate(el => el.scrollIntoView({ block: "end" }));
  await cards.nth(24).waitFor();
  await checkCards("追加後", photos.slice(0, 48).map(p => p.alt), photos.length);
  await checkZoom(page, config, expected);

  async function checkUrl(params: Record<string, string>) {
    // replaceState の通知が Playwright に届く前でも、画面側では URL が更新済み。
    const search = await page.evaluate(() => location.search);
    const actual = [...new URLSearchParams(search)].sort();
    console.log("URL の条件", actual);
    assert.deepEqual(actual, Object.entries(params).sort());
  }
  const alts = (numbers: number[]) => numbers.map(n => photos[n - 1].alt);
  assert.equal(await cards.getByAltText(photos.at(-1)!.alt, { exact: true }).count(), 0);
  await query.fill(lastProduct.name);
  await checkUrl({ q: lastProduct.name });
  await checkCards("末尾検索", alts(positions.last));
  await query.fill("");
  await checkUrl({});

  async function add(name: string, value: string) {
    await page.getByRole("combobox", { name, exact: true }).selectOption(value);
    await page.getByRole("button", { name: name + "を追加", exact: true }).click();
  }
  await add("商品", product.id);
  await checkUrl({ product: product.id });
  await checkCards("商品", alts(positions.product));
  await page.getByRole("button", { name: "すべて解除" }).click();
  await add("一般タグ", tag);
  await checkUrl({ tag });
  await checkCards("タグ", alts(positions.tag));
  await add("商品", product.id);

  async function checkBoth(name: string) {
    await cards.first().waitFor();
    await checkUrl({ product: product.id, tag });
    assert.equal(await query.inputValue(), "");
    const chips = page.getByRole("group", { name: "選択中の条件" }).getByRole("button");
    const labels = await chips.allInnerTexts();
    console.log("選択中の条件", labels);
    assert.deepEqual(labels.sort(), ["商品 " + product.name + " ×", "タグ " + tag + " ×"].sort());
    assert.ok(await chips.first().isVisible() && await chips.last().isVisible());
    await checkCards(name, alts(positions.both));
  }
  await checkBoth("AND");
  await page.reload();
  await checkBoth("再読み込み");
}

export async function browse(config: Config, viewport: Viewport, expected: Expected) {
  const site = await files(config.outputRoot);
  const types = new Map(Object.entries({
    ".html": "text/html", ".css": "text/css", ".js": "text/javascript",
    ".webp": "image/webp", ".json": "application/json",
  }));
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    const name = path === "/" ? "index.html" : path.slice(1);
    const data = site.get(name);
    if (!data || req.method !== "GET") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": types.get(extname(name)) ?? "application/octet-stream" }).end(data);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await withPage("http://127.0.0.1:" + address.port, page => checkGallery(page, config, expected), viewport);
  } finally {
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}
