import assert from "node:assert/strict";
import { readFile, readlink, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { startAdmin } from "../../src/admin/index.ts";
import { buildSite } from "../../src/build/index.ts";
import { PublicIndexSchema } from "../../src/core/index.ts";
import { loadConfig } from "../../src/core/node.ts";
import { readSnapshot } from "../../src/data/index.ts";
import { cli, expectFailure, sample } from "./sample.ts";
import { checkSite, files } from "./site.ts";

const table = "photos/2026-12.csv";

test("ファイルと管理画面で同じ写真を更新し、ルートとサブパスから閲覧できる", async t => {
  const { config, cwd, path } = await sample(t);
  const before = await readSnapshot(config);
  const photo = before.data.photos.find(p => p.thumbnail)!;
  const pin = before.data.products.find(p => !p.url)!;
  const fileEdit = { ...photo, tags: ["星空"], caption: "秋のコーデ" };
  await writeFile(join(config.dataRoot, table), [
    "image,products,tags,caption,thumbnail,alt",
    [photo.image, photo.products.join("|"), fileEdit.tags, fileEdit.caption, photo.thumbnail, photo.alt].join(","),
  ].join("\n"));
  const root = cli(cwd, "build");
  assert.equal(root.status, 0, root.stderr);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await checkSite(t, browser, config, fileEdit);

  const screenEdit = { ...photo, products: [pin.id], tags: ["冬空"], caption: "冬のコーデ" };
  const admin = await startAdmin(config, 0);
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(admin.url);
    await page.selectOption("#target", photo.id);
    assert.equal(await page.inputValue("#caption"), fileEdit.caption);
    for (const id of photo.products) {
      await page.locator(`#choices input[value="${id}"]`).setChecked(id === pin.id);
    }
    await page.fill("#tags", screenEdit.tags.join("|"));
    await page.fill("#caption", screenEdit.caption);
    const saved = page.waitForResponse(r => r.url() === admin.url + "/api/save");
    await page.click("#submit");
    assert.ok((await saved).ok());
    await page.close();
  } finally {
    await admin.close();
  }

  await writeFile(path, JSON.stringify({ base: "/album/test/" }));
  const sub = cli(cwd, "build", path);
  assert.equal(sub.status, 0, sub.stderr);
  await checkSite(t, browser, await loadConfig(path), screenEdit);
});

test("CLI は入力・画像のエラーを伝えて前回の出力を残し、次の成功時に不要な画像を除く", async t => {
  const { config, cwd, path } = await sample(t);
  expectFailure(cli(cwd, "build", path, path));
  expectFailure(cli(cwd, "build", "--unknown"));
  await buildSite(config);
  const previous = await files(config.outputRoot);
  const csv = join(config.dataRoot, table);
  const original = await readFile(csv, "utf8");
  await writeFile(csv, "bad\ninput");
  const invalid = cli(cwd, "build", path);
  expectFailure(invalid);
  assert.deepEqual(await files(config.outputRoot), previous);

  await writeFile(csv, original);
  const { data } = await readSnapshot(config);
  const removed = data.photos.find(p => p.thumbnail)!;
  await writeFile(join(config.photoRoot, removed.image), "corrupt");
  const broken = cli(cwd, "build", path);
  expectFailure(broken);
  assert.deepEqual(await files(config.outputRoot), previous);
  t.diagnostic(`不正入力 exit ${invalid.status}、画像破損 exit ${broken.status}、既存出力を維持`);

  await writeFile(csv, original.split("\n")[0] + "\n");
  const rebuilt = await buildSite(config);
  assert.equal(rebuilt.photoCount, data.photos.length - 1);
  const current = await files(config.outputRoot);
  const old = PublicIndexSchema.parse(JSON.parse(previous.get("photos.json")!.toString())).photos;
  const gone = old.find(p => p.id === removed.id)!;
  assert.ok(!current.has(gone.images.large.path.slice(config.base.length)));
});

test("出力に混じった別のファイルやリンクを消さない", async t => {
  const { config, cwd } = await sample(t);
  await buildSite(config);
  const extra = join(config.outputRoot, "_astro", "other.js");
  await writeFile(extra, "unrelated");
  const previous = await files(config.outputRoot);
  await assert.rejects(buildSite(config));
  assert.deepEqual(await files(config.outputRoot), previous);
  await unlink(extra);

  // 出力の内容が同じでも、外のファイルを指すリンクに置き換わっていたら停止する。
  const json = join(config.outputRoot, "photos.json");
  const outside = join(cwd, "outside.json");
  await rename(json, outside);
  await symlink(outside, json);
  await assert.rejects(buildSite(config));
  assert.equal(await readlink(json), outside);
  assert.deepEqual(await readFile(outside), previous.get("photos.json"));
});
