import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Diagnostic } from "../../src/core/index.ts";
import { DataError, readImports } from "../../src/data/index.ts";
import { readTable } from "../../src/data/table.ts";

async function importFile(t: TestContext, contents: string | Uint8Array) {
  const dir = await mkdtemp(join(tmpdir(), "wardrobe-import-"));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, "取り込み 一覧");
  await writeFile(path, contents);
  return path;
}

test("取得できない URL も後続の引用付き商品名も入力順に取り込める", async t => {
  const path = await importFile(t,
    '\uFEFFurl\tcategory\tname\r\n不正なURL\t\t\r\n\r\nhttps://example.org\that\t"白\t""雪""\r\n❄"');
  assert.deepEqual(await readImports(path), [
    { url: "不正なURL" },
    { url: "https://example.org", category: "hat", name: '白\t"雪"\r\n❄' },
  ]);
});

test("取り込み表の不明な列や空 URL、不正な文字コードは入力先を付けて拒否する", async t => {
  for (const text of ["url\tmemo\nx\tok", "name\turl\nA\t", Buffer.from([0x75, 0x72, 0x6c, 10, 0x82, 0xa0])]) {
    const path = await importFile(t, text);
    await assert.rejects(readImports(path), (error: unknown) => {
      assert.ok(error instanceof DataError);
      assert.equal(error.diagnostics[0].file, path);
      return true;
    });
  }
});

test("BOM・引用内改行・絵文字を含む原文の同じ値を列ごとに区別する", () => {
  const prefix = '\uFEFFimage, caption ,__proto__,alt,tags\r\n冬.png,"🌙,\r\n""雪""",同じ,';
  const text = prefix + "同じ,\n朝.jpg,,,,";
  const errors: Diagnostic[] = [];
  const rows = readTable(text, "冬.csv", "photos", errors);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows.map(row => row.source.line), [2, 4]);
  const { values, source: { columns } } = rows[0];
  assert.equal(values.caption, '🌙,\r\n"雪"');
  assert.equal(text.slice(columns.caption.start, columns.caption.end), '"🌙,\r\n""雪"""');
  assert.equal(columns.alt.start, prefix.length);
  assert.equal(columns.__proto__.end, prefix.length - 1);
  assert.equal(columns.tags.start, columns.tags.end);
  assert.equal(rows[1].source.columns.tags.end, text.length);
});

test("不正な引用・列数・単独 CR を報告し、境界の分かる次の行を読む", () => {
  const errors: Diagnostic[] = [];
  const text = 'image,alt\nbad"x,a\n"a"x,b\nc,d,e\nx,y\rvalid.png,ok\nz,"未完\n次""';
  const rows = readTable(text, "冬.csv", "photos", errors);
  assert.deepEqual(errors.map(d => d.line), [2, 3, 4, 5, 7]);
  assert.deepEqual(rows.map(r => r.values.image), ["valid.png"]);
});

test("空・重複・必須列なし・構文不正の見出しを次の行で代用しない", () => {
  for (const header of ["image,", "image, image ", "caption,tags", 'im"age,alt']) {
    const errors: Diagnostic[] = [];
    assert.deepEqual(readTable(header + "\nimage,alt\na.png,b", "冬.csv", "photos", errors), []);
    assert.equal(errors[0].line, 1);
  }
});
