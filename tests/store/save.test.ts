import assert from "node:assert/strict";
import fs, { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import * as sample from "../../samples/examples.ts";
import type { Edit, SaveResult } from "../../src/core/index.ts";
import { loadConfig, managedTable, photoId } from "../../src/core/node.ts";
import { readSnapshot } from "../../src/data/index.ts";
import { saveEdits } from "../../src/store/index.ts";

const [cape, pin] = sample.products;
const [evening, dawn] = sample.data.photos;
const latest = sample.snapshot.rows[evening.id].file;
const older = sample.snapshot.rows[dawn.id].file;
const handmade = { ...pin, id: "local-snow", name: "雪の結晶" };
const image = "雪/朝.png";
const bytes = new Uint8Array(await readFile(join(sample.config.photoRoot, evening.image)));
const add: Edit = { kind: "addPhoto", row: { image, products: handmade.name, caption: "[[雪景色]]" }, bytes };
const change: Edit = { kind: "updatePhoto", id: evening.id, changes: { caption: "変更" } };
const batch: Edit[] = [
  add, { kind: "addProduct", product: handmade },
  { kind: "updateProduct", id: cape.id, product: { ...cape, name: "月夜" } },
  change, { kind: "updatePhoto", id: dawn.id, changes: { tags: "冬" } },
];

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "wardrobe-save-"));
  t.after(() => rm(root, { recursive: true }));
  const path = join(root, "config.json");
  await cp("samples/config.json", path);
  const config = await loadConfig(path);
  await cp(sample.config.dataRoot, config.dataRoot, { recursive: true });
  await cp(sample.config.photoRoot, config.photoRoot, { recursive: true });
  const data = (file: string) => join(config.dataRoot, file);
  const photo = (file: string) => join(config.photoRoot, file);
  const before = await readSnapshot(config);
  const save = (edits: Edit[]) => saveEdits(config, before, edits);
  return { root, config, data, photo, before, save };
}

function failure(result: SaveResult, kind: Extract<SaveResult, { ok: false }>["kind"]) {
  assert.ok(!result.ok);
  assert.equal(result.kind, kind);
  assert.ok(result.diagnostics.some(d => d.severity === "error"));
  return result.diagnostics;
}

async function absent(file: string) {
  await assert.rejects(stat(file), { code: "ENOENT" });
}

test("複数月を編集し、改名後の対応、対象外の原文、追加先と全ての版を再読する", async t => {
  const now = new Date(2027, 0, 1);
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  const { config, data, photo } = await fixture(t);
  const csv = '\uFEFFimage,products,caption,備考\r\n夕 空.png,月衣|local-pin,"月,\r\n風","🌙"\r\n';
  await writeFile(data(latest), csv);
  const before = await readSnapshot(config);
  const edits = structuredClone(batch);
  const original = structuredClone({ config, before, edits });
  const result = await saveEdits(config, before, edits);
  assert.deepEqual({ config, before, edits }, original);
  const after = await readSnapshot(config);
  assert.deepEqual(result, {
    ok: true, versions: Object.fromEntries(Object.entries(after.files).map(([key, f]) => [key, f.version])),
  });
  assert.equal(after.files[latest].text, csv.replace('"月,\r\n風"', "変更"));
  assert.equal(after.files[older].text, before.files[older].text.replace("\t朝\t", "\t冬\t"));
  const untouched = "products/" + pin.id + ".json";
  assert.deepEqual(after.files[untouched], before.files[untouched]);
  for (const { id, products } of before.data.photos) {
    assert.deepEqual(after.data.photos.find(p => p.id === id)?.products, products);
  }
  assert.ok(after.data.products.find(p => p.id === cape.id)?.aliases.includes(cape.name));
  assert.deepEqual(after.data.products.find(p => p.id === handmade.id), handmade);
  assert.deepEqual(after.data.photos.find(p => p.image === image)?.products, [handmade.id]);
  assert.equal(after.rows[photoId(image)].file, managedTable(now));
  assert.deepEqual(await readFile(photo(image)), Buffer.from(bytes));
  assert.ok(after.warnings.length);
});

test("空の商品・写真一覧から最初の登録ができる", async t => {
  const { config, data } = await fixture(t);
  for (const dir of ["products", "photos"]) {
    for (const file of await fs.readdir(data(dir))) await rm(join(data(dir), file));
  }
  const result = await saveEdits(config, await readSnapshot(config), batch.slice(0, 2));
  assert.ok(result.ok);
  assert.deepEqual((await readSnapshot(config)).data.photos[0].products, [handmade.id]);
});

test("読み込み後に壊れた手編集、別表の追加、既存画像の消失では再読み込みを求める", async t => {
  for (const mutate of [
    async ({ data }: Fixture) => writeFile(data(older), new Uint8Array([255])),
    async ({ data }: Fixture) => writeFile(data("photos/new.csv"), "image\n"),
    async ({ photo }: Fixture) => rm(photo(dawn.image)),
  ]) {
    const f = await fixture(t);
    await mutate(f);
    const manual = await readFile(f.data(older));
    failure(await f.save(batch), "conflict");
    assert.deepEqual(await readFile(f.data(older)), manual);
    assert.equal(await readFile(f.data(latest), "utf8"), f.before.files[latest].text);
    await absent(f.photo(image));
  }
});
type Fixture = Awaited<ReturnType<typeof fixture>>;

test("登録されていない既存写真も保存直前の排他作成競合でも上書きしない", async t => {
  const { photo, save, before, config } = await fixture(t);
  const file = photo("existing.jpg");
  const manual = "手元の写真";
  await writeFile(file, manual);
  failure(await save([{ ...add, row: { image: "existing.jpg" } }]), "conflict");
  assert.equal(await readFile(file, "utf8"), manual);
  const open = fs.open;
  t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
    if (args[0] === photo(image)) await writeFile(photo(image), manual);
    return open(...args);
  });
  failure(await save(batch), "conflict");
  assert.equal(await readFile(photo(image), "utf8"), manual);
  assert.deepEqual(await readSnapshot(config), before);
});

test("親への逸脱、絶対パス、区切り偽装、切れたリンクと外部を指すリンクを拒否する", async t => {
  const { root, photo, data, save, config, before } = await fixture(t);
  await fs.symlink(root, photo("shortcut"));
  await fs.symlink(join(root, "absent"), photo("missing.png"));
  const outside = join(root, "outside.png");
  for (const name of ["../outside.png", outside, "shortcut/outside.png", "missing.png"]) {
    failure(await save([{ ...add, row: { image: name } }]), "outside");
  }
  failure(await save([{ ...change, changes: { thumbnail: "..\\outside.png" } }]), "outside");
  await absent(outside);
  assert.deepEqual(await readSnapshot(config), before);
  await fs.rename(data("products"), join(root, "external"));
  await fs.symlink(join(root, "external"), data("products"));
  failure(await save(batch), "outside");
  assert.equal(await readFile(join(root, "external", pin.id + ".json"), "utf8"),
    before.files["products/" + pin.id + ".json"].text);
  await absent(join(root, "external", handmade.id + ".json"));
});

test("ID 変更、重複、空の画像、分類不備とサムネイル欠落を一括で拒否する", async t => {
  const { save, photo, before, config } = await fixture(t);
  const invalid: Edit[][] = [
    [{ kind: "updateProduct", id: cape.id, product: pin }],
    [add, { ...change, id: photoId(image) }],
    [{ ...add, bytes: new Uint8Array() }],
    [{ kind: "addProduct", product: { ...handmade, category: "unknown" } }],
    [{ ...change, changes: { image: "other.jpg" } } as unknown as Edit],
  ];
  for (const edits of invalid) failure(await save(edits), "invalid");
  const diagnostics = failure(await save([add, { ...change, changes: { thumbnail: "absent.png" } }]), "invalid");
  const source = before.rows[evening.id];
  assert.ok(diagnostics.some(d => d.file === source.file && d.line === source.line));
  await absent(photo("雪"));
  assert.deepEqual(await readSnapshot(config), before);
});

test("新商品の ID が過去の別名を隠しても未編集の参照を変更しない", async t => {
  const { config, data } = await fixture(t);
  const product = { ...cape, aliases: [...cape.aliases, handmade.id] };
  await writeFile(data("products/" + cape.id + ".json"), JSON.stringify(product));
  await writeFile(data(older), "image\tproducts\ndawn.jpg\t" + handmade.id);
  const before = await readSnapshot(config);
  failure(await saveEdits(config, before, [{ kind: "addProduct", product: handmade }]), "invalid");
  assert.deepEqual(await readSnapshot(config), before);
});

test("読み取りの失敗は競合と区別し、変更を始めない", async t => {
  const { config, save, before, photo } = await fixture(t);
  t.mock.method(fs, "readFile", async () => { throw new Error("read"); });
  failure(await save(batch), "io");
  t.mock.restoreAll();
  await absent(photo(image));
  assert.deepEqual(await readSnapshot(config), before);
});

function failSecondReplacement(t: TestContext, manual?: string) {
  const rename = fs.rename;
  let count = 0;
  let first = "";
  t.mock.method(fs, "rename", async (from: string, to: string) => {
    if (++count === 1) first = to;
    if (count === 2) {
      if (manual) await writeFile(first, manual);
      throw new Error("rename");
    }
    return rename(from, to);
  });
  return () => count;
}

test("2件目の置換が失敗したら、既存ファイルを復旧し追加分を取り消す", async t => {
  const { config, before, save, photo } = await fixture(t);
  const count = failSecondReplacement(t);
  failure(await save(batch), "io");
  assert.ok(count() >= 2);
  await absent(photo("雪"));
  assert.deepEqual(await readSnapshot(config), before);
  assert.ok((await save(batch)).ok);
});

test("復旧時に手編集があれば退避を保持し、他の追加を取り消して次の保存を止める", async t => {
  const { before, save, photo, data } = await fixture(t);
  const file = "products/" + cape.id + ".json";
  const manual = "復旧直前の手編集";
  failSecondReplacement(t, manual);
  const diagnostics = failure(await save(batch), "io");
  assert.ok(diagnostics.some(d => d.file === file));
  await absent(photo(image));
  await absent(data("products/" + handmade.id + ".json"));
  failure(await save([change]), "io");
  assert.equal(await readFile(data(file), "utf8"), manual);
  assert.equal(await readFile(data(".wardrobe-save/backup/" + file), "utf8"), before.files[file].text);
});

test("後片付け失敗でも反映を維持し、照合済みの記録を移すと保存を再開できる", async t => {
  const { config, save, data, root } = await fixture(t);
  t.mock.method(fs, "rm", async () => { throw new Error("cleanup"); });
  failure(await save([change]), "io");
  t.mock.restoreAll();
  const after = await readSnapshot(config);
  assert.equal(after.data.photos.find(p => p.id === change.id)?.caption, change.changes.caption);
  failure(await saveEdits(config, after, [add]), "io");
  await fs.rename(data(".wardrobe-save"), join(root, "checked"));
  assert.ok((await saveEdits(config, await readSnapshot(config), [add])).ok);
});

test("検証用の複製を準備中に元の写真が消えた場合は入力不備と区別する", async t => {
  const { photo, data, before, save } = await fixture(t);
  const write = fs.writeFile;
  t.mock.method(fs, "writeFile", async (...args: Parameters<typeof fs.writeFile>) => {
    await rm(photo(dawn.image));
    return write(...args);
  }, { times: 1 });
  failure(await save(batch), "conflict");
  await absent(photo(image));
  assert.equal(await readFile(data(latest), "utf8"), before.files[latest].text);
});

test("画像が一部分だけ書き込まれた場合も取り消し、同じ保存先で再試行できる", async t => {
  const { config, before, photo, save } = await fixture(t);
  const open = fs.open;
  t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
    const handle = await open(...args);
    const write = handle.write.bind(handle);
    let first = true;
    t.mock.method(handle, "write", async (buffer: Uint8Array) => {
      if (!first) throw new Error("write");
      first = false;
      return write(buffer, 0, 1);
    });
    return handle;
  }, { times: 1 });
  failure(await save(batch), "io");
  await absent(photo(image));
  assert.deepEqual(await readSnapshot(config), before);
  assert.ok((await save(batch)).ok);
});

test("表にない空の任意列は増やさず、未指定の列は変更せずに既存の値を消せる", async t => {
  const { config, data } = await fixture(t);
  const text = 'image,caption,tags\n夕 空.png,"消す",冬\nmini.webp,"維持",夏\n';
  await writeFile(data(latest), text);
  const result = await saveEdits(config, await readSnapshot(config), [
    { ...change, changes: { caption: "", tags: undefined, alt: "", thumbnail: undefined } },
  ]);
  assert.ok(result.ok);
  assert.equal(await readFile(data(latest), "utf8"), text.replace('"消す"', ""));
});

test("商品欄に残した別名は並べ替えても保護し、明示的に外した場合は解除できる", async t => {
  const { config, save, before } = await fixture(t);
  const remove: Edit = { kind: "updateProduct", id: cape.id, product: { ...cape, aliases: [] } };
  const row = (products: string): Edit => ({ ...change, changes: { products } });
  failure(await save([remove, row(pin.id + "| " + cape.aliases[0])]), "invalid");
  assert.deepEqual(await readSnapshot(config), before);
  assert.ok((await save([remove, row(pin.id)])).ok);
  const after = await readSnapshot(config);
  assert.deepEqual(after.data.photos.find(p => p.id === evening.id)?.products, [pin.id]);
});
