import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { chromium } from "playwright";
import sharp from "sharp";
import { config as sample, data as examples } from "../../samples/examples.ts";
import { ImageMapSchema, type Config } from "../../src/core/index.ts";
import { loadConfig, photoId } from "../../src/core/node.ts";
import { prepareImages } from "../../src/images/index.ts";

const visitor = "fictional-bystander";
const image = "冬 服/夕 空.png";
const thumbnail = "小.jpg";
const id = photoId(image);

async function setup(t: TestContext, limits: Partial<Config> = {}) {
  const root = await mkdtemp(join(tmpdir(), "wardrobe-images-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  await writeFile(file, JSON.stringify({ base: "/site/", ...limits }));
  const config = await loadConfig(file);
  await mkdir(join(config.photoRoot, "冬 服"), { recursive: true });
  const photo = { ...examples.photos[0], id, image, thumbnail: "" };
  return { config, data: { ...examples, photos: [photo] }, photo, original: join(config.photoRoot, image) };
}

function picture(background = "orange") {
  return sharp({ create: { width: 80, height: 40, channels: 3, background } })
    .withMetadata({ orientation: 6 }).withExifMerge({ IFD0: { Artist: visitor } });
}

test("サンプルの一覧は指定画像を優先し、公開基点を含まない相対パスから読み出せる", async t => {
  const { config } = await setup(t);
  await cp(sample.photoRoot, config.photoRoot, { recursive: true });
  const map = await prepareImages(examples, config);
  assert.deepEqual(ImageMapSchema.parse(map), map);
  for (const photo of examples.photos) {
    for (const use of ["list", "large"] as const) {
      const input = use === "list" && photo.thumbnail ? photo.thumbnail : photo.image;
      const entry = map[photo.id][use];
      const expected = sharp(join(config.photoRoot, input));
      const { width, height } = await expected.metadata();
      const output = sharp(join(config.outputRoot, entry.path));
      assert.deepEqual(await output.raw().toBuffer(), await expected.raw().toBuffer());
      assert.deepEqual([entry.width, entry.height], [width, height]);
    }
  }
});

for (const format of ["png", "jpeg", "webp"] as const) {
  test(format + " は原本不変で長辺が上限ちょうどの拡大と 1 px 超過の一覧を判定する", async t => {
    const { config, data, original } = await setup(t, { listMax: 79, largeMax: 80 });
    const bytes = await picture().toFormat(format).toBuffer();
    await writeFile(original, bytes);
    const pair = (await prepareImages(data, config))[id];
    const source = await sharp(bytes).metadata();
    for (const use of ["list", "large"] as const) {
      const entry = pair[use];
      const output = await readFile(join(config.outputRoot, entry.path));
      const meta = await sharp(output).metadata();
      assert.ok(!output.includes(visitor));
      assert.deepEqual(meta.icc, source.icc);
      const dimensions = format === "webp" ? { width: meta.width, height: meta.height } : meta.autoOrient;
      assert.deepEqual({ width: entry.width, height: entry.height }, dimensions);
      if (use === "list" && format !== "webp") {
        assert.equal(meta.format, "webp");
        assert.equal(entry.height, config.listMax);
        assert.equal(entry.width, Math.round(config.listMax / 2));
        assert.equal(meta.orientation, undefined);
      } else {
        assert.equal(meta.format, format);
        assert.deepEqual(meta.autoOrient, source.autoOrient);
        assert.deepEqual(await sharp(output).raw().toBuffer(), await sharp(bytes).raw().toBuffer());
      }
    }
    assert.deepEqual(await readFile(original), bytes);
  });
}

test("再構築、一言変更、差し替え、上限変更で必要な用途だけを変換する", async t => {
  const { config, data, photo, original } = await setup(t, { listMax: 20, largeMax: 50 });
  photo.thumbnail = thumbnail;
  const preview = join(config.photoRoot, thumbnail);
  await writeFile(original, await picture().png().toBuffer());
  await writeFile(preview, await picture("green").jpeg().toBuffer());
  const resizes = t.mock.method(sharp.prototype, "webp");
  const build = async () => (await prepareImages(data, config))[id];
  const first = await build();
  assert.equal(resizes.mock.callCount(), 2);
  await rm(config.outputRoot, { recursive: true });
  photo.caption += "!";
  assert.deepEqual(await build(), first);
  assert.equal(resizes.mock.callCount(), 2);
  assert.equal((await readdir(join(config.outputRoot, "images"))).length, 2);
  await writeFile(preview, await picture("blue").jpeg().toBuffer());
  const changed = await build();
  assert.equal(resizes.mock.callCount(), 3);
  assert.notEqual(changed.list.path, first.list.path);
  assert.deepEqual(changed.large, first.large);
  await writeFile(original, await picture("pink").png().toBuffer());
  const replaced = await build();
  assert.equal(resizes.mock.callCount(), 4);
  assert.deepEqual(replaced.list, changed.list);
  assert.notEqual(replaced.large.path, first.large.path);
  config.listMax++;
  assert.equal((await build()).list.height, config.listMax);
  assert.equal(resizes.mock.callCount(), 5);
});

test("キャッシュ再利用時も撮影情報を除き、破損したキャッシュは作り直す", async t => {
  const { config, data, original } = await setup(t, { listMax: 20 });
  await writeFile(original, await picture().png().toBuffer());
  const build = async () => (await prepareImages(data, config))[id].list.path;
  const first = await build();
  const dir = join(config.cacheRoot, "images");
  const [key] = await readdir(dir);
  const file = join(dir, key);
  const cached = (await readFile(file)).subarray(32);
  const legacy = await sharp(cached).keepIccProfile().withExif({ IFD0: { Artist: visitor } }).webp().toBuffer();
  assert.ok(legacy.includes(visitor));
  const digest = createHash("sha256").update(key).update(legacy).digest();
  await writeFile(file, Buffer.concat([digest, legacy]));
  const resizes = t.mock.method(sharp.prototype, "webp");
  const output = await readFile(join(config.outputRoot, await build()));
  assert.equal(resizes.mock.callCount(), 0);
  assert.ok(!output.includes(visitor));
  await writeFile(file, "broken");
  assert.equal(await build(), first);
  assert.equal(resizes.mock.callCount(), 1);
});

test("読めない原本、ルート外参照、壊れた指定サムネイルでは対象を示して失敗する", async t => {
  const { config, data, original, photo } = await setup(t);
  const outside = join(config.dataRoot, "outside.png");
  await mkdir(config.dataRoot);
  await writeFile(outside, await picture().png().toBuffer());
  await assert.rejects(prepareImages(data, config), error => String(error).includes(image));
  await symlink(outside, original);
  await assert.rejects(prepareImages(data, config));
  await rm(original);
  await cp(outside, original);
  photo.thumbnail = thumbnail;
  await writeFile(join(config.photoRoot, thumbnail), "bad");
  await assert.rejects(prepareImages(data, config), error => String(error).includes(thumbnail));
});

test("縮小前に切断 JPEG、APNG、動画 WebP を拒否する", async t => {
  const { config, data, original } = await setup(t, { listMax: 10, largeMax: 20 });
  const truncated = (await picture().jpeg().toBuffer()).subarray(0, -4);
  const frames = Buffer.alloc(40 * 80 * 3);
  frames.fill(255, 40 * 40 * 3);
  const pages = sharp(frames, { raw: { width: 40, height: 80, pageHeight: 40, channels: 3 } });
  const webp = await pages.webp().toBuffer();
  assert.equal((await sharp(webp).metadata()).pages, 2);
  const png = await picture().png().toBuffer();
  const animation = Buffer.from("000000086163544c0000000200000000f38d9370", "hex");
  const apng = Buffer.concat([png.subarray(0, 33), animation, png.subarray(33)]);
  for (const bytes of [truncated, apng, webp]) {
    await writeFile(original, bytes);
    await assert.rejects(prepareImages(data, config));
  }
});

test("出力・キャッシュのディレクトリや生成名からリンク先の原本へ書き込まない", async t => {
  const { config, data, original } = await setup(t, { listMax: 20 });
  const bytes = await picture().png().toBuffer();
  await writeFile(original, bytes);
  await prepareImages(data, config);
  for (const root of [config.outputRoot, config.cacheRoot]) {
    const dir = join(root, "images");
    const file = join(dir, (await readdir(dir))[0]);
    await rm(file);
    await symlink(original, file);
    await assert.rejects(prepareImages(data, config));
    await rm(dir, { recursive: true });
    await symlink(config.photoRoot, dir);
    await assert.rejects(prepareImages(data, config));
    await rm(dir);
    assert.deepEqual(await readFile(original), bytes);
    assert.deepEqual(await readdir(config.photoRoot), ["冬 服"]);
  }
});

test("短辺が半画素になる縮小では保存された画像の実寸を返す", async t => {
  const { config, data, original } = await setup(t, { listMax: 11 });
  const bytes = await sharp({ create: { width: 100, height: 50, channels: 3, background: "green" } })
    .png().toBuffer();
  await writeFile(original, bytes);
  const list = (await prepareImages(data, config))[id].list;
  const actual = await sharp(join(config.outputRoot, list.path)).metadata();
  assert.equal(list.width, config.listMax);
  assert.equal(list.height, actual.height);
  assert.ok(Math.abs(list.height - list.width / 2) <= 0.5);
});

test("読み込み時にも縮小される JPEG の一覧は Sharp の出力寸法を返す", async t => {
  const { config, data, original } = await setup(t);
  const bytes = await sharp({ create: { width: 1170, height: 2532, channels: 3, background: "red" } })
    .jpeg().toBuffer();
  await writeFile(original, bytes);
  const list = (await prepareImages(data, config))[id].list;
  const meta = await sharp(join(config.outputRoot, list.path)).metadata();
  assert.equal(list.height, config.listMax);
  assert.deepEqual([list.width, list.height], [meta.width, meta.height]);
});

test("CMYK の JPEG を縮小する場合だけ表示用の RGB に変換する", async t => {
  const { config, data, original } = await setup(t, { listMax: 20 });
  const bytes = await sharp({ create: { width: 80, height: 40, channels: 3, background: "orange" } })
    .withIccProfile("cmyk").jpeg().toBuffer();
  await writeFile(original, bytes);
  const pair = (await prepareImages(data, config))[id];
  const large = await sharp(join(config.outputRoot, pair.large.path)).metadata();
  assert.equal(large.space, "cmyk");
  assert.deepEqual(large.icc, (await sharp(bytes).metadata()).icc);
  const list = sharp(join(config.outputRoot, pair.list.path));
  assert.equal((await list.metadata()).space, "srgb");
  const [r, g, b] = await list.raw().toBuffer();
  assert.ok(r > g && g > b);
});

test("設定を読んだ後で保存先の祖先がリンクになっても管理外にディレクトリを作らない", async t => {
  const { config, data, original } = await setup(t, { outputRoot: "build/site" });
  await writeFile(original, await picture().png().toBuffer());
  await mkdir(config.dataRoot);
  await symlink(config.dataRoot, join(config.outputRoot, ".."));
  await assert.rejects(prepareImages(data, config));
  assert.deepEqual(await readdir(config.dataRoot), []);
});

async function browserDisplay(t: TestContext) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  return async function display(bytes: Buffer) {
    const format = (await sharp(bytes).metadata()).format;
    return page.evaluate(async url => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      return { width: img.naturalWidth, height: img.naturalHeight, red: ctx.getImageData(0, 0, 1, 1).data[0] };
    }, "data:image/" + format + ";base64," + bytes.toString("base64"));
  };
}

test("PNG の色指定による表示色と WebP の表示寸法を Chromium で確かめる", async t => {
  const { config, data, original } = await setup(t, { listMax: 20 });
  const display = await browserDisplay(t);
  const bytes = await sharp({ create: { width: 80, height: 40, channels: 3, background: "gray" } })
    .png().toBuffer();
  const gamma = Buffer.from("0000000467414d41000186a000000000", "hex");
  gamma.writeUInt32BE(crc32(gamma.subarray(4, -4)), 12);
  const png = Buffer.concat([bytes.subarray(0, 33), gamma, bytes.subarray(33)]);
  await writeFile(original, png);
  const pair = (await prepareImages(data, config))[id];
  const expected = await display(png);
  const large = await display(await readFile(join(config.outputRoot, pair.large.path)));
  const list = await display(await readFile(join(config.outputRoot, pair.list.path)));
  assert.deepEqual(large, expected);
  assert.ok(Math.abs(list.red - expected.red) < 5);

  await writeFile(original, await picture().webp().toBuffer());
  const { path, width, height } = (await prepareImages(data, config))[id].large;
  const webp = await display(await readFile(join(config.outputRoot, path)));
  assert.deepEqual([width, height], [webp.width, webp.height]);
});

test("16 ビット白黒 PNG の明るさを一覧の縮小でも保つ", async t => {
  const { config, data, original } = await setup(t);
  const display = await browserDisplay(t);
  // Little CMS の cmsCreateGrayProfile で作った D50、ガンマ 1 の架空の入力プロファイル。
  const profile = Buffer.from(
    "AAABXGxjbXMEQAAAbW50ckdSQVlYWVogB+oADAAaAA8AKgAQYWNzcEFQUEwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPbW" +
    "AAEAAAAA0y1sY21zAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEZGVzYwAAALQAAAA2" +
    "Y3BydAAAAOwAAABMd3RwdAAAATgAAAAUa1RSQwAAAUwAAAAQbWx1YwAAAAAAAAABAAAADGVuVVMAAAAaAAAAHABnAHIAYQB5" +
    "ACAAYgB1AGkAbAB0AC0AaQBuAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAADAAAAAcAE4AbwAgAGMAbwBwAHkAcgBpAGcAaAB0" +
    "ACwAIAB1AHMAZQAgAGYAcgBlAGUAbAB5WFlaIAAAAAAAAPbWAAEAAAAA0y1wYXJhAAAAAAAAAAAAAQAA",
    "base64");
  // 圧縮を抑えて、Chromium への転送が複数回に分かれる入力を作る。
  const pixels = await sharp({ create: { width: 1500, height: 1200, channels: 3, background: "gray" } })
    .toColourspace("grey16").png({ compressionLevel: 0 }).toBuffer();
  const payload = Buffer.concat([Buffer.from("gray\0\0"), deflateSync(profile)]);
  const chunk = Buffer.alloc(payload.length + 12);
  chunk.writeUInt32BE(payload.length);
  chunk.write("iCCP", 4);
  payload.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const png = Buffer.concat([pixels.subarray(0, 33), chunk, pixels.subarray(33)]);
  await writeFile(original, png);
  const pair = (await prepareImages(data, config))[id];
  const list = await display(await readFile(join(config.outputRoot, pair.list.path)));
  assert.ok(Math.abs(list.red - (await display(png)).red) < 5);
});
