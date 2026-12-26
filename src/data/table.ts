import { ImportRowSchema, type Diagnostic, type RowSource } from "../core/index.ts";

interface Cell {
  value: string;
  range: { start: number; end: number };
}

interface TableRow {
  values: Record<string, string>;
  source: RowSource;
}

// 区切りや改行を消費する直前に、引用符を含む原文でのセルの終端を記録する。
function* records(text: string, delimiter: string) {
  let pos = text.startsWith("\uFEFF") ? 1 : 0;
  let line = 1;
  while (pos < text.length) {
    const firstLine = line;
    const recordStart = pos;
    const cells: Cell[] = [];
    let error: string | undefined;

    for (;;) {
      const start = pos;
      const quoted = text[pos] === '"';
      if (quoted) {
        let closed = false;
        pos++;
        while (pos < text.length) {
          const char = text[pos++];
          if (char === "\n") line++;
          if (char !== '"') continue;
          if (text[pos] !== '"') {
            closed = true;
            break;
          }
          pos++;
        }
        if (!closed) {
          error = "引用符が閉じていません";
        }
      }
      while (pos < text.length && text[pos] !== delimiter && text[pos] !== "\n" && text[pos] !== "\r") {
        if (quoted || text[pos] === '"') error = "引用符の位置が不正です";
        pos++;
      }

      const value = quoted ? text.slice(start + 1, pos - 1).replaceAll('""', '"') : text.slice(start, pos);
      cells.push({ value, range: { start, end: pos } });
      if (text[pos] !== delimiter) break;
      pos++;
    }

    const empty = pos === recordStart;
    if (text[pos] === "\r") {
      pos++;
      if (text[pos] !== "\n") error = "改行には LF または CRLF を使用してください";
    }
    if (text[pos] === "\n") pos++;
    if (!empty || error) yield { cells, line: firstLine, error };
    line++;
  }
}

export function readTable(
  text: string, file: string, kind: "photos" | "imports", diagnostics: Diagnostic[],
): TableRow[] {
  const delimiter = kind === "imports" || file.endsWith(".tsv") ? "\t" : ",";
  const required = kind === "imports" ? "url" : "image";
  const rows: TableRow[] = [];
  let header: string[] | undefined;

  for (const { cells, line, error } of records(text, delimiter)) {
    const report = (reason: string) => diagnostics.push({ severity: "error", file, line, reason });
    if (error) {
      report(error);
      if (!header) return [];
      continue;
    }
    if (!header) {
      header = cells.map(cell => cell.value.trim());
      if (header.includes("") || new Set(header).size !== header.length) {
        report("列名が空か重複しています");
        return [];
      }
      if (!header.includes(required)) {
        report(required + " 列がありません");
        return [];
      }
      if (kind === "imports") {
        const extra = header.filter(name => !Object.hasOwn(ImportRowSchema.shape, name));
        if (extra.length) {
          report("未対応の取り込み列 " + extra.join(", "));
          return [];
        }
      }
      continue;
    }
    if (cells.length !== header.length) {
      report("列数が見出しと異なります（" + cells.length + " 列）");
      continue;
    }
    const values = Object.fromEntries(header.map((name, i) => [name, cells[i].value]));
    const columns = Object.fromEntries(header.map((name, i) => [name, cells[i].range]));
    rows.push({ values, source: { file, line, columns } });
  }
  if (!header) diagnostics.push({ severity: "error", file, line: 1, reason: "見出しがありません" });
  return rows;
}
