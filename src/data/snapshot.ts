import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import type { ZodType } from "zod";
import {
  CategoriesSchema, ImagePathSchema, PhotoRowSchema, splitCaption, TermsSchema,
  type Config, type Diagnostic, type Photo, type RowSource, type Snapshot, type Terms,
} from "../core/index.ts";
import { photoId } from "../core/node.ts";
import { decode, throwIfErrors } from "./input.ts";
import { productIndex, splitValues } from "./products.ts";
import { readTable } from "./table.ts";

// 実パスは診断に含めず、入力側で直せるファイル名・列・行だけを示す。
function readFailure(error: unknown): string {
  if (error instanceof Error && "code" in error) {
    if (error.code === "ENOENT") return "見つかりません";
    if (error.code === "ERR_ENCODING_INVALID_ENCODED_DATA") return "UTF-8 として読み込めません";
    return "読み込み失敗 " + error.code;
  }
  return error instanceof Error ? error.message : String(error);
}

async function inside(root: string, file: string) {
  const path = await realpath(join(root, file));
  const rest = relative(root, path);
  if (rest === ".." || rest.startsWith("../")) throw new Error("指定されたルートの外を指しています");
  return path;
}

function inputs(root: string, diagnostics: Diagnostic[]) {
  const files: Snapshot["files"] = {};

  async function list(dir: string, pattern: RegExp) {
    try {
      const names = await readdir(await inside(root, dir));
      return names.filter(name => pattern.test(name)).sort().map(name => dir + "/" + name);
    } catch (error) {
      diagnostics.push({ severity: "error", file: dir, reason: readFailure(error) });
      return undefined;
    }
  }

  async function read(file: string, optional = false) {
    try {
      const path = await inside(root, file);
      if (!(await stat(path)).isFile()) throw new Error("通常ファイルではありません");
      const bytes = await readFile(path);
      const text = decode(bytes);
      files[file] = { text, version: createHash("sha256").update(bytes).digest("hex") };
      return text;
    } catch (error) {
      if (!optional || (error as NodeJS.ErrnoException).code !== "ENOENT") {
        diagnostics.push({ severity: "error", file, reason: readFailure(error) });
      }
      return undefined;
    }
  }

  async function json(file: string): Promise<unknown> {
    const text = await read(file);
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (error) {
      diagnostics.push({ severity: "error", file, reason: readFailure(error) });
      return undefined;
    }
  }

  async function dictionary<T>(file: string, schema: ZodType<T>) {
    const raw = await json(file);
    if (raw === undefined) return undefined;
    const result = schema.safeParse(raw);
    if (result.success) return result.data;
    for (const issue of result.error.issues) {
      diagnostics.push({ severity: "error", file, reason: issue.path.join(".") + " " + issue.message });
    }
    return undefined;
  }

  return { files, list, read, json, dictionary };
}

function imageChecks(root: string, diagnostics: Diagnostic[]) {
  const originals = new Map<string, { file: string; line: number; path: string }[]>();

  async function check(column: "image" | "thumbnail", path: string, { file, line }: RowSource) {
    if (!ImagePathSchema.safeParse(path).success) return;
    let key = path;
    try {
      const info = await stat(await inside(root, path), { bigint: true });
      if (!info.isFile()) throw new Error("通常ファイルではありません");
      key = String(info.dev) + ":" + info.ino;
    } catch (error) {
      diagnostics.push({ severity: "error", file, line, reason: column + " " + path + " " + readFailure(error) });
    }
    if (column === "image") {
      const group = originals.get(key) ?? [];
      group.push({ file, line, path });
      originals.set(key, group);
    }
  }

  function reportDuplicates() {
    for (const group of originals.values()) {
      if (group.length < 2) continue;
      for (const { file, line, path } of group) {
        diagnostics.push({ severity: "error", file, line, reason: "image が重複しています " + path });
      }
    }
  }

  return { check, reportDuplicates };
}

function checkTerms(caption: string, terms: Terms, { file, line }: RowSource, diagnostics: Diagnostic[]) {
  const unknown = new Set<string>();
  for (const part of splitCaption(caption)) {
    if (typeof part !== "string" && !Object.hasOwn(terms, part.term)) unknown.add(part.term);
  }
  for (const term of unknown) diagnostics.push({ severity: "warning", file, line, reason: "未登録の用語 " + term });
}

export async function readSnapshot(config: Config): Promise<Snapshot> {
  const diagnostics: Diagnostic[] = [];
  const input = inputs(config.dataRoot, diagnostics);
  try {
    if (!(await stat(config.dataRoot)).isDirectory()) throw new Error("登録先がディレクトリではありません");
  } catch (error) {
    diagnostics.push({ severity: "error", file: ".", reason: readFailure(error) });
    throwIfErrors(diagnostics);
  }
  const categories = await input.dictionary("categories.json", CategoriesSchema);
  const terms = await input.dictionary("terms.json", TermsSchema);
  await input.read("imports.tsv", true);
  const productFiles = await input.list("products", /\.json$/);
  const entries = new Map<string, unknown>();
  for (const file of productFiles ?? []) entries.set(file, await input.json(file));
  const index = productIndex(productFiles && entries, categories, diagnostics);
  const images = imageChecks(config.photoRoot, diagnostics);
  const photos: Photo[] = [];
  const rows: Snapshot["rows"] = {};

  const tables = await input.list("photos", /\.(csv|tsv)$/);
  for (const file of tables?.reverse() ?? []) {
    const text = await input.read(file);
    if (text === undefined) continue;
    for (const { values, source } of readTable(text, file, "photos", diagnostics)) {
      const { image, thumbnail, caption = "", alt = "" } = values;
      const result = PhotoRowSchema.safeParse(values);
      if (!result.success) {
        for (const issue of result.error.issues) {
          const column = String(issue.path[0]);
          diagnostics.push({ severity: "error", file, line: source.line,
            reason: column + " " + values[column] + " " + issue.message });
        }
      }
      // 不正な列があっても、同じ行の他の参照は調べる。
      await images.check("image", image, source);
      if (thumbnail) await images.check("thumbnail", thumbnail, source);
      const products = index.resolve(values.products, source);
      if (terms) checkTerms(caption, terms, source, diagnostics);
      if (!result.success) continue;
      const id = photoId(image);
      rows[id] = source;
      photos.push({ id, image, ...(thumbnail && { thumbnail }), ...products,
        tags: splitValues(values.tags), caption, alt });
    }
  }
  images.reportDuplicates();
  throwIfErrors(diagnostics);
  return {
    data: { categories: categories!, terms: terms!, products: index.products, photos },
    files: input.files, rows, warnings: diagnostics,
  };
}
