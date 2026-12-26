import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boothItemId, ImportRowSchema, PhotoRowSchema, ProductSchema, splitCaption,
} from "../../src/core/index.ts";
import { managedTable, photoId } from "../../src/core/node.ts";

const product = {
  id: "local-hat", name: "帽子", originalName: "帽子", category: "hat", shop: "", aliases: [],
};

test("販売リンクに許可しない文字列も取り込み時は行単位で報告できる", () => {
  for (const url of ["javascript:void(0)", "file:///tmp/a", "//example.org", "https:missing"]) {
    assert.throws(() => ProductSchema.parse({ ...product, url }));
    assert.equal(ImportRowSchema.parse({ url }).url, url);
  }
  for (const url of ["http://example.org", "https://example.org/作品"]) {
    assert.equal(ProductSchema.parse({ ...product, url }).url, url);
  }
});

test("言語やショップの異なる BOOTH リンクも同じ商品にだけ使える", () => {
  const number = "12345678901234567890";
  assert.throws(() => ProductSchema.parse({ ...product, url: "https://booth.pm/ja/items/007" }));
  for (const url of [
    "https://booth.pm/en/items/" + number + "/?ref=1",
    "https://hat.booth.pm/items/" + number,
  ]) {
    assert.equal(boothItemId(url), number);
    ProductSchema.parse({ ...product, id: "booth-" + number, url });
    assert.throws(() => ProductSchema.parse({ ...product, url }));
    assert.throws(() => ProductSchema.parse({ ...product, id: "booth-1", url }));
  }
  assert.equal(boothItemId("https://notbooth.pm/items/1"), null);
  assert.throws(() => ProductSchema.parse({ ...product, id: "booth-1", url: "https://example.org/" }));
});

test("商品ファイルに使えない ID と番号の別表記を拒否する", () => {
  for (const id of ["local-../hat", "local-", "booth-0", "booth-01"]) {
    assert.throws(() => ProductSchema.parse({ ...product, id }));
  }
});

test("写真の独自列を許し、別の画像と区別できる ID を画像の相対パスから作る", () => {
  const image = "春/花 見.PNG";
  const row = PhotoRowSchema.parse({ image, memo: "追加列", caption: "🌸" });
  assert.equal(photoId(row.image), photoId(image));
  assert.match(photoId(image), /^[a-f0-9]{64}$/);
  assert.notEqual(photoId(image), photoId("秋/花 見.PNG"));
  for (const invalid of ["/a.jpg", "a/../b.png", "x//a.webp", "./a.png", "x\\a.jpg", "x.svg"]) {
    assert.throws(() => PhotoRowSchema.parse({ image, thumbnail: invalid }));
    assert.throws(() => photoId(invalid));
  }
});

test("一言から用語だけを分け、空の指定や閉じ忘れを含む原文を復元できる", () => {
  const caption = "🌸 <&> [[春]][[未知]] [[]] [[未完";
  const parts = splitCaption(caption);
  assert.deepEqual(parts.filter(part => typeof part !== "string"), [{ term: "春" }, { term: "未知" }]);
  assert.equal(parts.map(part => typeof part === "string" ? part : "[[" + part.term + "]]").join(""), caption);
});

test("保存月が変わると追記先が変わり、名前の降順で新しい月が先に来る", () => {
  const last = managedTable(new Date(2026, 11, 31));
  const next = managedTable(new Date(2027, 0, 1));
  assert.ok(last < next);
  assert.equal(next, managedTable(new Date(2027, 0, 31)));
});
