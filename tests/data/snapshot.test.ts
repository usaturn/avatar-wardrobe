import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import * as sample from "../../samples/examples.ts";
import { loadConfig, type Config } from "../../src/core/node.ts";
import { DataError, readSnapshot } from "../../src/data/index.ts";

async function fixture(t: TestContext, copy = true) {
  const root = await mkdtemp(join(tmpdir(), "wardrobe-snapshot-"));
  t.after(() => rm(root, { recursive: true }));
  await cp("samples/config.json", join(root, "config.json"));
  if (copy) {
    await cp("samples/data", join(root, "data"), { recursive: true });
    await cp("samples/photos", join(root, "photos"), { recursive: true });
  }
  const config = await loadConfig(join(root, "config.json"));
  const put = (file: string, text: string | Uint8Array) => writeFile(join(config.dataRoot, file), text);
  return { config, put };
}

async function errors(config: Config) {
  try {
    await readSnapshot(config);
  } catch (error) {
    assert.ok(error instanceof DataError);
    return error.diagnostics;
  }
  assert.fail("不正な登録データを受理しました");
}

const latest = "photos/2026-12.csv";
const older = "photos/2026-11-managed.tsv";
const [cape, pin] = sample.products;

test("2か月分の写真、商品、版、出典が共通の入出力例と一致する", async () => {
  assert.deepEqual(await readSnapshot(sample.config), sample.snapshot);
});

test("引用改行の後にある一つのセルだけを差し替えて読み直せる", async t => {
  const { config, put } = await fixture(t);
  const text = '\uFEFFimage,caption,memo,thumbnail\r\n夕 空.png,"🌙,\r\n空",維持,\r\nmini.webp,"維持",維持,';
  await put(latest, text);
  const first = await readSnapshot(config);
  const [, image] = first.data.photos;
  const { file, line, columns } = first.rows[image.id];
  assert.equal(line, 4);
  const { start, end } = columns.caption;
  const original = first.files[file].text;
  await put(file, original.slice(0, start) + "編集" + original.slice(end));
  const changed = await readSnapshot(config);
  assert.equal(changed.files[file].text, text.replace('"維持"', "編集"));
  assert.notEqual(changed.files[file].version, first.files[file].version);
  assert.equal(changed.data.photos[1].caption, "編集");
  assert.deepEqual(changed.data.photos[0], first.data.photos[0]);
  assert.equal(image.thumbnail, undefined);
});

test("ID は同名と別名より優先し、同分類も残して未知の入力だけを警告する", async t => {
  const { config, put } = await fixture(t);
  const other = { ...pin, id: "local-other", aliases: [pin.id, " 別名 ", "別名"] };
  await put("products/local-other.json", JSON.stringify(other));
  const caption = "[[夜光糸]]・[[constructor]]・[[constructor]]";
  await put(latest, "image, products ,tags,caption\n夕 空.png, local-pin |別名||local-other|未知|未知, 春 |春|🌸," + caption);
  await put(older, "image\ndawn.jpg\n");
  const { data, warnings } = await readSnapshot(config);
  assert.ok(data.products.some(p => p.id === cape.id));
  const [photo] = data.photos;
  assert.deepEqual(photo.products, [pin.id, other.id]);
  assert.deepEqual(photo.tags, ["春", "🌸"]);
  assert.deepEqual(photo.unknownProducts, ["未知"]);
  assert.equal(photo.caption, caption);
  assert.deepEqual(warnings.map(d => [d.severity, d.file, d.line]), [["warning", latest, 2], ["warning", latest, 2]]);
});

test("別月の重複、曖昧さ、欠損と未知語を一度に元の物理行へ割り当てる", async t => {
  const { config, put } = await fixture(t);
  const other = { ...pin, id: "local-other" };
  await put("products/local-other.json", JSON.stringify(other));
  await put(latest, 'image,products,thumbnail,caption\n夕 空.png,星ピン,,"最初\n続き"\n' +
    '不在.jpg,,不在.webp,[[未登録]][[未登録]]\n../禁止.jpg,星ピン,,');
  await put(older, "image\n夕 空.png\n");
  const diagnostics = await errors(config);
  const failures = diagnostics.filter(d => d.severity === "error");
  assert.deepEqual(failures.map(d => [d.file, d.line]), [
    [older, 2], [latest, 2], [latest, 2], [latest, 4], [latest, 4], [latest, 5], [latest, 5],
  ]);
  assert.ok(failures.some(d => d.reason.includes(pin.id) && d.reason.includes(other.id)));
  assert.deepEqual(diagnostics.filter(d => d.severity === "warning").map(d => d.line), [4]);
});

test("別名の元画像も重複として扱い、写真ルート外のサムネイルを拒否する", async t => {
  const { config, put } = await fixture(t);
  await link(join(config.photoRoot, "dawn.jpg"), join(config.photoRoot, "別名.jpg"));
  await symlink(join(config.dataRoot, "terms.json"), join(config.photoRoot, "外.png"));
  await put(latest, "image,thumbnail\n別名.jpg,外.png");
  assert.deepEqual((await errors(config)).map(d => d.file), [older, latest, latest]);
});

test("ファイル名や分類の不整合に加えて、ID と URL から両方の重複元を示す", async t => {
  const { config, put } = await fixture(t);
  await put("products/copy.json", JSON.stringify({ ...pin, category: "constructor" }));
  await put("products/local-link.json", JSON.stringify({ ...pin, id: "local-link", url: cape.url }));
  const diagnostics = await errors(config);
  const forFile = (file: string) => diagnostics.filter(d => d.file === "products/" + file + ".json");
  assert.equal(forFile("copy").length, 3);
  assert.equal(forFile(pin.id).length, 1);
  assert.equal(forFile("local-link").length, 2);
  assert.equal(forFile(cape.id).length, 1);
});

test("辞書と取り込み表の版は元バイト列を使い、取り込み内容の検査は分離する", async t => {
  const { config, put } = await fixture(t);
  const terms = "\uFEFF" + JSON.stringify(sample.data.terms);
  await put("terms.json", terms);
  await put("imports.tsv", "url\t余分\n不正\t値");
  const { files } = await readSnapshot(config);
  assert.equal(files["terms.json"].text, terms);
  assert.equal(files["terms.json"].version, createHash("sha256").update(terms).digest("hex"));
  assert.equal(files["imports.tsv"].text, await readFile(join(config.dataRoot, "imports.tsv"), "utf8"));
});

test("Shift_JIS の表と壊れた辞書を拒否し、別月の画像も検査する", async t => {
  const { config, put } = await fixture(t);
  await put(latest, Buffer.concat([Buffer.from("image\n"), Buffer.from([0x82, 0xa0]), Buffer.from(".jpg")]));
  await put("terms.json", "{");
  await put(older, "image\tcaption\nmissing.png\t[[用語]]");
  assert.deepEqual((await errors(config)).map(d => d.file), [older, latest, "terms.json"]);
});

test("登録先の欠落と初回登録前の空のディレクトリを区別する", async t => {
  const { config, put } = await fixture(t, false);
  assert.deepEqual((await errors(config)).map(d => d.file), ["."]);
  await mkdir(config.dataRoot);
  assert.deepEqual((await errors(config)).map(d => d.file), ["categories.json", "photos", "products", "terms.json"]);
  for (const dir of ["products", "photos"]) await mkdir(join(config.dataRoot, dir));
  await put("categories.json", "{}");
  await put("terms.json", "{}");
  assert.deepEqual((await readSnapshot(config)).data.photos, []);
  await put(latest, "image\n未作成.png");
  assert.deepEqual((await errors(config)).map(d => [d.file, d.line]), [[latest, 2]]);
});
