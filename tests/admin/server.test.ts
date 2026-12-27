import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFile, readFile, readdir, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { startAdmin } from "../../src/admin/index.ts";
import { loadConfig } from "../../src/core/node.ts";
import { readSnapshot } from "../../src/data/index.ts";
import { fixture, pageFor } from "./fixture.ts";

const manual = { kind: "addProduct", name: "新作", category: "hair", aliases: [] };
const url = "https://booth.pm/ja/items/12345";

function post(origin: string, version: string, operation: object, headers = new Headers({
  origin, "X-Wardrobe": "save",
}), image?: Buffer) {
  const body = new FormData();
  body.set("data", JSON.stringify({ ...operation, version }));
  if (image) body.set("file", new File([new Uint8Array(image)], "photo.png"));
  return fetch(origin + "/api/save", { method: "POST", headers, body });
}

test("管理画面と一致する Host、Origin、専用ヘッダーが揃った要求だけを受け付ける", async t => {
  const { origin, config, state } = await fixture(t);
  const { version } = await state();
  const before = await readSnapshot(config);
  for (const [source, token] of [
    [null, "save"], ["null", "save"], ["http://127.0.0.1:1", "save"], [origin, null], [origin, "other"],
  ]) {
    const headers = new Headers();
    if (source) headers.set("Origin", source);
    if (token) headers.set("X-Wardrobe", token);
    assert.equal((await post(origin, version, manual, headers)).status, 403);
  }
  const preflight = await fetch(origin + "/api/save", {
    method: "OPTIONS", headers: {
      origin: "http://localhost:4000", "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "x-wardrobe",
    },
  });
  assert.ok(!preflight.ok && !preflight.headers.has("Access-Control-Allow-Origin"));
  const status = await new Promise<number | undefined>((resolve, reject) => {
    request(origin + "/api/state", { headers: { host: "other.example:" + new URL(origin).port } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject).end();
  });
  assert.equal(status, 403);
  assert.deepEqual((await readSnapshot(config)).files, before.files);
  assert.ok((await post(origin, (await state()).version, manual)).ok);
  assert.equal((await readSnapshot(config)).data.products.length, before.data.products.length + 1);
});

test("画面を開いた後と取り込み中の手編集を上書きしない", async t => {
  const { origin, config, state, requested } = await fixture(t, async item => {
    await appendFile(file, " ");
    return pageFor(item, manual.name);
  });
  const file = join(config.dataRoot, "products/local-pin.json");
  const text = await readFile(file, "utf8");
  const { version } = await state();
  await appendFile(file, "\n");
  const operation = { kind: "import", category: manual.category, urls: [url] };
  assert.equal((await post(origin, version, operation)).status, 409);
  assert.equal(requested.length, 0);
  assert.equal((await post(origin, (await state()).version, operation)).status, 409);
  assert.deepEqual(requested, [url]);
  assert.equal(await readFile(file, "utf8"), text + "\n ");
  assert.ok(!(await readSnapshot(config)).data.products.some(product => product.url === url));
});

test("同名の未登録写真と写真ルート外を保護し、写真の行も増やさない", async t => {
  const { origin, config, state } = await fixture(t);
  const before = await readSnapshot(config);
  const { version } = await state();
  const bytes = await readFile("samples/photos/夕 空.png");
  for (const image of ["未登録.png", "../外.png"]) {
    const path = join(config.photoRoot, image);
    await writeFile(path, "original");
    const response = await post(origin, version, { kind: "addPhoto", image, products: [], tags: "", caption: "" },
      undefined, bytes);
    assert.ok(!response.ok);
    assert.equal(await readFile(path, "utf8"), "original");
  }
  assert.deepEqual((await readSnapshot(config)).data.photos, before.data.photos);
});

test("商品番号の取り違えと自作品の再取得を拒み、番号だけで手動登録できる", async t => {
  const { origin, config, requested, state } = await fixture(t);
  const { version } = await state();
  const before = await readSnapshot(config);
  assert.ok(!(await post(origin, version, { ...manual, url, number: "222" })).ok);
  assert.ok(!(await post(origin, version, { kind: "refresh", id: "local-pin" })).ok);
  assert.deepEqual((await readSnapshot(config)).files, before.files);
  assert.ok((await post(origin, version, { ...manual, number: "00123" })).ok);
  const added = (await readSnapshot(config)).data.products.find(product => product.name === manual.name);
  assert.equal(added?.id, "booth-123");
  assert.equal(requested.length, 0);
});

test("登録済みの BOOTH 商品の手入力と、入力中の外部変更を区別する", async t => {
  const { origin, state, config } = await fixture(t);
  const before = await readSnapshot(config);
  const { version } = await state();
  const product = before.data.products.find(p => p.id.startsWith("booth-"))!;
  const operation = { ...manual, number: product.id.slice("booth-".length) };
  assert.equal((await post(origin, version, operation)).status, 400);
  assert.deepEqual((await readSnapshot(config)).files, before.files);
  await appendFile(join(config.dataRoot, "products", product.id + ".json"), "\n");
  assert.equal((await post(origin, version, operation)).status, 409);
});

test("公開できない動画 WebP は写真ファイルも行も追加しない", async t => {
  const { origin, state, config } = await fixture(t);
  const before = await readSnapshot(config);
  const photos = await readdir(config.photoRoot);
  const bytes = await sharp(Buffer.concat([Buffer.alloc(300), Buffer.alloc(300, 255)]), {
    raw: { width: 10, height: 20, channels: 3, pageHeight: 10 },
  }).webp({ delay: [80, 80] }).toBuffer();
  const operation = { kind: "addPhoto", image: "動く写真.webp", products: [], tags: "", caption: "" };
  const response = await post(origin, (await state()).version, operation, undefined, bytes);
  assert.equal(response.status, 400);
  assert.deepEqual(await readdir(config.photoRoot), photos);
  assert.deepEqual((await readSnapshot(config)).data.photos, before.data.photos);
});

test("ブラウザが先に開いたままの未使用の接続があっても終了できる", async () => {
  const server = await startAdmin(await loadConfig("samples/config.json"), 0);
  const client = connect(Number(new URL(server.url).port), "127.0.0.1");
  let closing: Promise<void> | undefined;
  try {
    await once(client, "connect");
    // 先の接続をサーバーが受け入れてから終了する。
    await (await fetch(server.url + "/api/state")).json();
    let timedOut = false;
    client.setTimeout(1500, () => {
      timedOut = true;
      client.destroy();
    });
    closing = server.close();
    await closing;
    assert.ok(!timedOut);
  } finally {
    client.destroy();
    if (!closing) await server.close();
  }
});
