import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { importBooth } from "../../src/booth/index.ts";
import type { ImportOptions, Product } from "../../src/core/index.ts";

const first = "https://booth.pm/ja/items/9260582";
const alias = "https://booth.pm/en/items/09260582?ref=shop";
const second = "https://potatocloset.booth.pm/items/8579409";
const last = "https://booth.pm/ja/items/301";
const existing: Product = {
  id: "booth-9260582", name: "手編み", originalName: "旧題", shop: "旧店",
  category: "outfit", aliases: ["ニット", "セーター"],
};

function page(url: string) {
  const product = { "@type": "Product", name: "雪の帽子", brand: { name: "白い森" }, url };
  return new Response(`<script type="application/ld+json">${JSON.stringify(product)}</script>`);
}

const pause = Symbol("待機");

function source(reply: (url: string) => Response = page) {
  const history: (string | typeof pause)[] = [];
  const options: ImportOptions = {
    existing: [], refresh: [], categories: { accessory: "小物", outfit: "衣装" },
    async fetch(url, init) {
      history.push(url);
      assert.equal(init.redirect, "manual");
      assert.ok(init.signal instanceof AbortSignal);
      await setImmediate();
      return reply(url);
    },
    async wait(ms) {
      await setImmediate();
      assert.ok(Number.isFinite(ms) && ms > 0);
      history.push(pause);
    },
  };
  return { options, history };
}

test("言語やショップが異なる重複と URL のない登録済み商品を取得しない", async () => {
  const { options, history } = source();
  options.existing = [existing];
  const result = await importBooth([
    { url: alias }, { url: second, name: " 帽子 ", category: " outfit " },
    { url: "https://booth.pm/en/items/8579409" }, { url: last, name: " ", category: " " },
  ], options);
  assert.deepEqual(history, [second, pause, last]);
  assert.deepEqual(result.skipped, [existing.id, "booth-8579409"]);
  const fields = { originalName: "雪の帽子", shop: "白い森", aliases: [] };
  assert.deepEqual(result.changes, [
    { kind: "addProduct", product: { ...fields, id: "booth-8579409", name: "帽子", category: "outfit", url: second } },
    { kind: "addProduct", product: { ...fields, id: "booth-301", name: "雪の帽子", category: "accessory", url: last } },
  ]);
  assert.deepEqual(result.failures, []);
});

test("明示更新は販売情報だけを置き換え、失敗した既存商品の再取得も防ぐ", async () => {
  const { options, history } = source(url => url === alias ? page(first) : new Response(null, { status: 404 }));
  options.categories = { outfit: "衣装" };
  options.existing = [structuredClone(existing), { ...existing, id: "booth-8579409", url: second }];
  options.refresh = [...options.existing.map(p => p.id), "booth-301"];
  const before = structuredClone(options.existing);
  const result = await importBooth([
    { url: alias, name: "指定名", category: "missing" }, { url: first },
    { url: second }, { url: second },
  ], options);
  assert.deepEqual(history, [alias, pause, second]);
  assert.deepEqual(result.changes, [{
    kind: "updateProduct", id: existing.id,
    product: { ...before[0], originalName: "雪の帽子", shop: "白い森", url: first },
  }]);
  assert.deepEqual(result.skipped, [existing.id, "booth-8579409"]);
  assert.deepEqual(result.failures.map(f => f.url), [second]);
  assert.deepEqual(options.existing, before);
});

test("許可外 URL と未知の分類で通信せず、同じ商品の訂正行で取り込める", async () => {
  const { options, history } = source();
  options.categories = { outfit: "衣装" };
  const invalid = [
    "http://booth.pm/ja/items/9260582", "https://booth.pm.example.org/items/9260582",
    "https://u@booth.pm/ja/items/9260582", "https://booth.pm:8443/ja/items/9260582",
  ];
  const result = await importBooth([
    ...invalid.map(url => ({ url, category: "outfit" })),
    { url: alias }, { url: first, category: "constructor" }, { url: first, category: "outfit" },
  ], options);
  assert.deepEqual(history, [first]);
  assert.deepEqual(result.failures.map(f => f.url), [...invalid, alias, first]);
  assert.equal(result.changes[0].product.url, first);
});

function redirect(location: string) {
  return new Response(null, { status: 302, headers: { location } });
}

test("相対転送にも間隔を空け、商品が同じと確認できた転送先だけに接続する", async () => {
  const target = "https://booth.pm/en/items/9260582";
  const { options, history } = source(url => url === first ? redirect("/en/items/9260582") : page(url));
  const result = await importBooth([{ url: first }, { url: second }], options);
  assert.deepEqual(history, [first, pause, target, pause, second]);
  assert.deepEqual(result.changes.map(c => c.product.url), [target, second]);

  for (const destination of ["//example.org/items/9260582", "http://booth.pm/ja/items/9260582", last]) {
    const blocked = source(() => redirect(destination));
    const report = await importBooth([{ url: first }], blocked.options);
    assert.deepEqual(blocked.history, [first]);
    assert.deepEqual(report.failures.map(f => f.url), [first]);
  }
});

test("転送の上限に達したら次の商品に進む", async () => {
  let hop = 0;
  const { options, history } = source(url =>
    url === last || hop > 4 ? page(url) : redirect(`?hop=${++hop}`));
  const result = await importBooth([{ url: first }, { url: last }], options);
  assert.deepEqual(history.filter(value => typeof value === "string"), [
    first, first + "?hop=1", first + "?hop=2", first + "?hop=3", last,
  ]);
  assert.deepEqual(result.failures.map(f => f.url), [first]);
  assert.deepEqual(result.changes.map(c => c.product.url), [last]);
});

test("取得・読み取り・照合に失敗しても変更案を残し、未登録の重複にも失敗理由を返す", async () => {
  const detail = "非公開の通信情報";
  const readError = "https://booth.pm/ja/items/101";
  const missing = "https://booth.pm/ja/items/102";
  const mismatch = "https://booth.pm/ja/items/103";
  const { options, history } = source(url => {
    if (url === first) throw new Error(detail);
    if (url === readError) return new Response(new ReadableStream({ start(c) { c.error(new Error(detail)); } }));
    if (url === missing) return new Response("<html></html>");
    if (url === mismatch) return page(first);
    return page(url);
  });
  const failed = [first, alias, readError, missing, mismatch];
  const result = await importBooth([second, ...failed, last].map(url => ({ url })), options);
  assert.deepEqual(history, [second, pause, first, pause, readError, pause, missing, pause, mismatch, pause, last]);
  assert.deepEqual(result.changes.map(c => c.product.url), [second, last]);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.failures.map(f => f.url), failed);
  assert.notEqual(result.failures[0].reason, result.failures[1].reason);
  assert.ok(result.failures[1].reason.includes(result.failures[0].reason));
  assert.ok(result.failures.every(f => f.reason.trim() && !f.reason.includes(detail)));
});

test("待機失敗時は未送信の商品だけを後続行で再試行できる", async () => {
  const { options, history } = source(url => url === first ? redirect(alias) : page(url));
  let waits = 0;
  options.wait = async ms => {
    assert.ok(Number.isFinite(ms) && ms > 0);
    history.push(pause);
    if (++waits <= 2) throw new Error();
  };
  const result = await importBooth([first, alias, last, last].map(url => ({ url })), options);
  assert.deepEqual(history, [first, pause, pause, pause, last]);
  assert.deepEqual(result.failures.map(f => f.url), [first, alias, last]);
  assert.deepEqual(result.changes.map(c => c.product.url), [last]);
});
