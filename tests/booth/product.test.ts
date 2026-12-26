import assert from "node:assert/strict";
import { test } from "node:test";
import { ImportFailure, itemUrl, readProduct } from "../../src/booth/product.ts";

const url = "https://booth.pm/ja/items/751";
const product = { "@type": "Product", name: "薄雲 <&> 🌙", brand: { name: "空工房" }, url };

function script(value: unknown) {
  return `<script type="Application/LD+JSON; charset=utf-8">${JSON.stringify(value)}</script>`;
}

test("URL パーサーの補正で不正な入力が商品 URL にならない", () => {
  assert.deepEqual(itemUrl(`  ${url}  `), { id: "booth-751", url });
  for (const input of [
    "/ja/items/751", "https:booth.pm/ja/items/751", "https://x..booth.pm/items/751",
    "https://booth.pm/ja/ite\tms/751", "https://booth.pm\\ja/items/751", url + "?a=1 2",
  ]) {
    assert.equal(itemUrl(input), null, input);
  }
});

test("壊れたブロックや他商品を飛ばし、情報がそろった最初の同一商品を選ぶ", () => {
  const page = `
    <script type="application/ld+json">{bad}</script>
    ${script({ ...product, url: "https://booth.pm/ja/items/752" })}
    ${script([null, 42, { "@graph": [
      { ...product, brand: { name: "  " } },
      { ...product, "@type": "Offer", name: "別の型" },
      [{ ...product, "@type": ["Thing", "Product"], name: ` ${product.name} `, url: ` ${url} ` }],
    ] }])}
    ${script({ ...product, name: "後の候補" })}`;
  assert.deepEqual(readProduct(page, "booth-751"), {
    originalName: product.name, shop: product.brand.name, url,
  });
});

test("不完全な商品や許可外の販売先を採用しない", () => {
  for (const change of [
    { name: " " }, { brand: null }, { url: "/ja/items/751" }, { url: "http://booth.pm/ja/items/751" },
  ]) {
    assert.throws(() => readProduct(script({ ...product, ...change }), "booth-751"), ImportFailure);
  }
});

test("対象商品の情報が欠けているとき、別商品が混ざっても失敗理由は変わらない", () => {
  function reason(entries: unknown[]) {
    try {
      readProduct(script(entries), "booth-751");
    } catch (error) {
      assert.ok(error instanceof ImportFailure);
      return error.message;
    }
    assert.fail("不完全な候補が採用された");
  }
  const incomplete = { ...product, brand: null };
  const other = { ...product, url: "https://booth.pm/ja/items/752" };
  const missing = reason([incomplete]);
  assert.notEqual(missing, reason([other]));
  assert.equal(reason([incomplete, other]), missing);
  assert.equal(reason([other, incomplete]), missing);
});
