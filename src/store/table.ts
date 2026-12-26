import type { PhotoRow, RowSource } from "../core/index.ts";

function decode(cell: string): string {
  return cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell;
}

// readTable で検証済みの見出しには RowSource がない。引用内の区切りと改行は読み飛ばす。
function headerOf(text: string, delimiter: string) {
  const names: string[] = [];
  let start = text.match(/^\uFEFF?[\r\n]*/)![0].length;
  let quoted = false;
  for (let end = start; ; end++) {
    const char = text[end];
    if (char === '"') quoted = !quoted;
    if (char !== undefined && (quoted || (char !== delimiter && char !== "\r" && char !== "\n"))) continue;
    names.push(decode(text.slice(start, end)).trim());
    if (char !== delimiter) return { names, end };
    start = end + 1;
  }
}

export function editTable(
  file: string, text: string | undefined, rows: RowSource[],
  updates: Map<number, Partial<PhotoRow>>, additions: PhotoRow[],
): string {
  const delimiter = file.endsWith(".tsv") ? "\t" : ",";
  const original = text ?? ["image", "products", "tags", "caption", "thumbnail", "alt"].join(delimiter);
  const { names, end } = headerOf(original, delimiter);
  const fields = new Set(names);
  for (const values of [...updates.values(), ...additions]) {
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && value !== "") fields.add(key);
    }
  }
  const extra = [...fields].slice(names.length);

  function encode(value: string) {
    return value.includes(delimiter) || /["\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  }
  function cells(keys: string[], values: Partial<PhotoRow>) {
    return keys.map(key => encode(Object.hasOwn(values, key) ? values[key] ?? "" : "")).join(delimiter);
  }

  const patches: { start: number; end: number; value: string }[] = [];
  if (extra.length) patches.push({ start: end, end, value: delimiter + extra.map(encode).join(delimiter) });
  let lastStart = 0;
  for (const { line, columns } of rows) {
    lastStart = Math.max(lastStart, columns[names[0]].start);
    const changes = updates.get(line) ?? {};
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined || !Object.hasOwn(columns, key)) continue;
      const { start, end } = columns[key];
      if (decode(original.slice(start, end)) !== value) patches.push({ start, end, value: encode(value) });
    }
    // 末尾の空セルと同じ位置に挿入する場合は、セルの置換が先。
    if (extra.length) {
      const { end } = columns[names.at(-1)!];
      patches.push({ start: end, end, value: delimiter + cells(extra, changes) });
    }
  }

  let offset = 0;
  let result = "";
  for (const patch of patches.sort((a, b) => a.start - b.start)) {
    result += original.slice(offset, patch.start) + patch.value;
    offset = patch.end;
  }
  result += original.slice(offset);
  if (additions.length) {
    const boundary = original.endsWith("\n") ? original.length : lastStart;
    const newline = original.slice(0, boundary).endsWith("\r\n") ? "\r\n" : "\n";
    if (!result.endsWith("\n")) result += newline;
    for (const row of additions) result += cells([...fields], row) + newline;
  }
  return result;
}
