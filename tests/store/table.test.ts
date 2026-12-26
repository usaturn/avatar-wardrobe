import assert from "node:assert/strict";
import test from "node:test";
import type { Diagnostic, PhotoRow } from "../../src/core/index.ts";
import { readTable } from "../../src/data/table.ts";
import { editTable } from "../../src/store/table.ts";

function parse(text: string, file: string) {
  const diagnostics: Diagnostic[] = [];
  const rows = readTable(text, file, "photos", diagnostics);
  assert.deepEqual(diagnostics, []);
  return rows;
}

test("引用改行と空行を残し、最後の空セルの変更と列の追加を同時に行う", () => {
  const file = "photos/winter.csv";
  const header = '"備考,\n詳細",image, caption ';
  const first = '"手書き😊\nメモ",a.jpg,"そのまま"';
  const last = ',"b.jpg",';
  const text = "\uFEFF\r\n" + header + "\r\n" + first + "\r\n\r\n" + last;
  const rows = parse(text, file).map(row => row.source);
  const changes = { caption: '雪,"夜"\n朝', alt: "景色" };
  const edited = editTable(file, text, rows, new Map([[rows[1].line, changes]]), [
    { image: "c.png", memo: "追加" },
  ]);
  assert.equal(edited, text.replace(header, header + ",alt,memo")
    .replace(first, first + ",,").replace(last, last + '"雪,""夜""\n朝",景色,') +
    "\r\n,c.png,,,追加\r\n");
  const parsed = parse(edited, file);
  assert.equal(parsed[1].values.caption, changes.caption);
  assert.equal(parsed[1].values.alt, changes.alt);
});

test("見出しだけの表に複数行を追記し、既存の独自列と後続行の新規列を読める", () => {
  const file = "photos/month.tsv";
  const header = '"memo\t詳細"\timage\tconstructor';
  const rows: PhotoRow[] = [
    { image: "1.jpg", "memo\t詳細": "雨\t雪" },
    { image: "2.webp", tags: "冬" },
  ];
  const edited = editTable(file, header, [], new Map(), rows);
  const parsed = parse(edited, file);
  assert.ok(edited.startsWith(header));
  assert.equal(parsed[0].values["memo\t詳細"], rows[0]["memo\t詳細"]);
  assert.equal(parsed[0].values.constructor, "");
  assert.equal(parsed[1].values.tags, rows[1].tags);
});
