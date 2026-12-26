import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Config, Diagnostic, SaveResult, Snapshot } from "../core/index.ts";
import { DataError, readSnapshot } from "../data/index.ts";

export const journal = ".wardrobe-save";
export const recovery = "保存が進行中でないことを確認し、退避と現物を照合してください。" +
  "必要な復旧を済ませてから .wardrobe-save を別の場所へ移し、再読み込みしてください。";

type Failure = Extract<SaveResult, { ok: false }>;

export class SaveError extends Error {
  constructor(readonly kind: Failure["kind"], readonly diagnostics: Diagnostic[]) {
    super(diagnostics[0].reason);
  }
}

export function fail(kind: Failure["kind"], file: string, reason: string, line?: number): never {
  throw new SaveError(kind, [{ severity: "error", file, line, reason }]);
}

export function hasCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

export function failure(error: unknown, file: string): SaveError {
  if (error instanceof SaveError) return error;
  const code = error instanceof Error && "code" in error ? " (" + error.code + ")" : "";
  return new SaveError("io", [{ severity: "error", file, reason: "ファイル操作に失敗しました" + code }]);
}

export function conflict(file: string): never {
  fail("conflict", file, "登録内容または保存先が変わりました。再読み込みしてください");
}

export function version(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function inspect(path: string, file: string) {
  try {
    const info = await fs.lstat(path);
    if (info.isSymbolicLink()) fail("outside", file, "リンク経由の保存はできません");
    return info;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw failure(error, file);
  }
}

// loadConfig 以降にルートの途中がリンクに差し替わった場合もたどらない。
export async function checkPath(path: string, file: string) {
  const parents = [];
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) parents.push(dir);
  for (const parent of parents.reverse()) {
    const info = await inspect(parent, file);
    if (!info) return undefined;
    if (!info.isDirectory()) conflict(file);
  }
  return inspect(path, file);
}

export async function checkRoots({ dataRoot, photoRoot }: Config) {
  if (await checkPath(join(dataRoot, journal), journal)) {
    fail("io", journal, "保存記録が残っています。" + recovery);
  }
  await checkPath(photoRoot, ".");
  for (const dir of ["products", "photos"]) await inspect(join(dataRoot, dir), dir);
}

export async function checkFile(path: string, file: string, expected: string) {
  const info = await inspect(path, file);
  if (!info?.isFile()) conflict(file);
  try {
    if (version(await fs.readFile(path)) !== expected) conflict(file);
  } catch (error) {
    if (hasCode(error, "ENOENT")) conflict(file);
    throw failure(error, file);
  }
  return info;
}

// ファイル名は登録先から列挙する。呼び出し側の Snapshot のキーをパスとして使わない。
export async function checkVersions(root: string, expected: Snapshot["files"]) {
  const files = ["categories.json", "terms.json"];
  if (await inspect(join(root, "imports.tsv"), "imports.tsv")) files.push("imports.tsv");
  for (const [dir, suffix] of [["products", /\.json$/], ["photos", /\.(csv|tsv)$/]] as const) {
    const path = join(root, dir);
    if (!(await inspect(path, dir))?.isDirectory()) conflict(dir);
    try {
      for (const name of await fs.readdir(path)) {
        if (suffix.test(name)) files.push(dir + "/" + name);
      }
    } catch (error) {
      throw failure(error, dir);
    }
  }
  const missing = new Set(Object.keys(expected));
  for (const file of files) {
    if (!missing.delete(file)) {
      await inspect(join(root, file), file);
      conflict(file);
    }
    await checkFile(join(root, file), file, expected[file].version);
  }
  for (const file of missing) conflict(file);
}

export async function snapshot(config: Config, kind: "conflict" | "invalid") {
  try {
    return await readSnapshot(config);
  } catch (error) {
    if (!(error instanceof DataError)) throw error;
    const diagnostics = error.diagnostics.filter(d => d.severity === "error");
    // DataError は元の errno を持たない。読み取りの失敗には data の診断にコードが残る。
    if (diagnostics.some(d => /^(?:(?:image|thumbnail) [\s\S]+ )?読み込み失敗 E[A-Z0-9_]+$/.test(d.reason))) {
      throw new SaveError("io", diagnostics);
    }
    if (kind === "conflict") {
      diagnostics.push({ severity: "error", file: ".", reason: "登録内容を確認し、再読み込みしてください" });
    }
    throw new SaveError(kind, diagnostics);
  }
}
