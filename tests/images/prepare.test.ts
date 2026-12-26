import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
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
      assert.deepEqual({ width: entry.width, height: entry.height }, meta.autoOrient);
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
