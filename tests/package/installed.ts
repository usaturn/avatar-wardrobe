import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { crc32 } from "node:zlib";
import { chromium, type Browser } from "playwright";
import sharp from "sharp";
import type { Config, Product } from "../../src/core/index.ts";
import { loadConfig } from "../../src/core/node.ts";
import { readSnapshot } from "../../src/data/index.ts";
import { checkSite, files } from "../integration/site.ts";

function reject(cwd: string, bin: string, args: string[], env = process.env) {
  const result = spawnSync(bin, args, { cwd, env, encoding: "utf8", timeout: 10000 });
  if (result.error) throw result.error;
  assert.ok(result.status && result.status > 0, args.join(" "));
  assert.ok(result.stderr.trim(), args.join(" "));
  return result;
}

async function checkPaths(cwd: string, bin: string) {
  // 設定を省略しても、登録先のリンクをたどって初期ファイルを作らない。
  const settings = join(cwd, "empty.json");
  await writeFile(settings, "{}");
  const outside = await mkdtemp(join(cwd, "outside-"));
  await symlink(outside, (await loadConfig(settings)).dataRoot, "dir");
  reject(cwd, bin, ["init", "--config", settings]);
  assert.deepEqual(await readdir(outside), []);

  const path = join(cwd, "作業 用", "設定", "config.json");
  reject(cwd, bin, ["init", "--config", path, "--config", path]);
  reject(cwd, bin, ["init", "--config", "--refresh"]);
  reject(cwd, bin, ["init", "--config", path, "extra"]);
  assert.ok(!existsSync(path) && !existsSync(join(cwd, "--refresh")));

  const link = join(cwd, "link");
  await symlink(join(cwd, "node_modules"), link, "dir");
  const target = join(link, "album");
  reject(cwd, bin, ["init", "--config", join(target, "config.json")]);
  assert.ok(!existsSync(target));

  execFileSync(bin, ["init", "--config", path], { cwd });
  const config = await loadConfig(path);
  await readSnapshot(config);
  assert.ok(config.dataRoot.startsWith(join(cwd, "作業 用", "設定") + "/"));
  assert.ok(existsSync(config.photoRoot));
  await writeFile(path, JSON.stringify({ cacheRoot: target }));
  for (const command of ["init", "admin", "import", "build"]) {
    reject(cwd, bin, [command, "--config", path]);
  }
  assert.ok(!existsSync(target) && !existsSync(config.outputRoot));
}

export async function exercise(t: TestContext, tgz: string, installBrowser = false) {
  const cwd = await mkdtemp(join(tmpdir(), "wardrobe-user-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd, encoding: "utf8" });
  const options = ["--omit=dev", "--no-audit", "--no-fund"];
  run("npm", "init", "-y");
  run("npm", "install", ...options, tgz);
  if (installBrowser) t.diagnostic(run("npx", "--no-install", "playwright", "install", "chromium"));
  const bin = join(cwd, "node_modules/.bin/avatar-wardrobe");
  run(bin, "init");
  run("npx", "--no-install", "avatar-wardrobe", "init");
  const path = join(cwd, "private/config.json");
  const config = await loadConfig(path);
  await readSnapshot(config);
  await checkPaths(cwd, bin);
  t.diagnostic("初期化・npx・設定の切り替え・禁止先の検査に成功");
  const product = await checkImport(t, cwd, bin, config);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const photo = await register(cwd, bin, browser, config, product);
  t.diagnostic("管理画面で商品と写真を紐付けて保存");

  t.diagnostic(run(bin, "build").trim());
  await checkSite(t, browser, config, photo);

  const beforeData = await files(config.dataRoot);
  const originals = await files(config.photoRoot);
  const edited = JSON.stringify({ base: "/album/test/" });
  await writeFile(path, edited);
  run(bin, "init");
  run("npm", "ci", ...options);
  t.diagnostic(run(bin, "build").trim());
  assert.equal(await readFile(path, "utf8"), edited);
  assert.deepEqual(await files(config.dataRoot), beforeData);
  assert.deepEqual(await files(config.photoRoot), originals);
  await checkSite(t, browser, await loadConfig(path), photo);

  const site = await files(config.outputRoot);
  await writeFile(path, JSON.stringify({ base: "../" }));
  reject(cwd, bin, ["build"]);
  assert.deepEqual(await files(config.outputRoot), site);
  t.diagnostic("再初期化と再導入で設定・辞書・写真表・原本を保持、不正設定でも前回出力を保持");
}

async function checkImport(t: TestContext, cwd: string, bin: string, config: Config) {
  const url = "https://booth.pm/ja/items/900000000001";
  const missing = "https://booth.pm/ja/items/900000000002";
  const table = join(config.dataRoot, "imports.tsv");
  const header = await readFile(table, "utf8");
  const env = {
    ...process.env,
    NODE_OPTIONS: "--import=" + new URL("./booth.mjs", import.meta.url).href,
    EDIT_TERMS: "",
    ITEM_NAME: "架空の青い帽子",
  };
  const products = async () => (await readSnapshot(config)).data.products;
  await appendFile(table, url + "\t\t\n" + missing + "\t\t\n");
  const partial = reject(cwd, bin, ["import"], env);
  assert.ok(partial.stderr.includes(missing) && partial.stderr.includes("404"), partial.stderr);
  const [item] = await products();
  assert.equal(item.url, url);
  assert.equal(item.name, env.ITEM_NAME);
  t.diagnostic(partial.stdout.trim());

  await writeFile(table, header + url + "\t\t\n");
  env.ITEM_NAME = "架空の青い帽子 改訂版";
  const run = (...args: string[]) => execFileSync(bin, ["import", ...args], { cwd, env, encoding: "utf8" });
  t.diagnostic(run().trim());
  assert.deepEqual(await products(), [item]);

  const conflict = reject(cwd, bin, ["import", "--refresh"], {
    ...env, EDIT_TERMS: join(config.dataRoot, "terms.json"),
  });
  assert.deepEqual(await products(), [item]);
  t.diagnostic("保存競合時 " + conflict.stdout.trim());
  t.diagnostic(run("--refresh").trim());
  assert.deepEqual(await products(), [{ ...item, originalName: env.ITEM_NAME }]);
  return item;
}

async function picture() {
  // 一覧用に縮小するときに、導入先の Playwright による色変換が必要な PNG。
  const png = await sharp({ create: { width: 640, height: 320, channels: 3, background: "gray" } })
    .png().toBuffer();
  const gamma = Buffer.from("0000000467414d41000186a000000000", "hex");
  gamma.writeUInt32BE(crc32(gamma.subarray(4, -4)), 12);
  return Buffer.concat([png.subarray(0, 33), gamma, png.subarray(33)]);
}

async function register(cwd: string, bin: string, browser: Browser, config: Config, product: Product) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const server = spawn(bin, ["admin", "--port", "0"], { cwd, stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(server, "close");
  try {
    const started = once(server.stdout, "data", { signal: AbortSignal.timeout(10000) });
    const [line] = await Promise.race([started, closed]);
    const url = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url, String(line));
    const loaded = new Set<string>();
    page.on("response", r => { if (r.ok()) loaded.add(r.url()); });
    assert.ok((await page.goto(url))?.ok());
    await page.locator("#file:enabled").waitFor({ state: "attached" });
    assert.ok(loaded.has(url + "/admin.css") && loaded.has(url + "/client.js"));
    const name = "湖畔の朝.png";
    const buffer = await picture();
    await page.locator("#file").setInputFiles({ name, mimeType: "image/png", buffer });
    await page.getByRole("checkbox", { name: new RegExp(product.id) }).check();
    await page.locator("#caption").fill("雲の多い日");
    const [saved] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/api/save")),
      page.locator("#submit").click(),
    ]);
    assert.equal(saved.status(), 200, await saved.text());
    const [photo] = (await readSnapshot(config)).data.photos;
    assert.deepEqual(photo.products, [product.id]);
    assert.deepEqual(await readFile(join(config.photoRoot, name)), buffer);
    return photo;
  } finally {
    server.kill("SIGTERM");
    await page.close();
    assert.equal((await closed)[0], 0);
  }
}
