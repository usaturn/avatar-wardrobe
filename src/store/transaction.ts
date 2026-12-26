import fs from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Config, Diagnostic, Snapshot } from "../core/index.ts";
import type { Proposal } from "./edits.ts";
import {
  checkFile, checkPath, checkVersions, conflict, failure, hasCode, journal, SaveError, snapshot, version,
} from "./files.ts";

interface Undo {
  file: string;
  restore: () => Promise<void>;
}

async function stage(root: string, before: Snapshot, proposal: Proposal) {
  const staged = join(root, "staged");
  for (const dir of ["products", "photos"]) {
    await fs.mkdir(join(staged, dir), { recursive: true });
    await fs.mkdir(join(root, "backup", dir), { recursive: true });
  }
  const manifest = {
    files: [...proposal.files.keys()].map(file => ({ file, previous: before.files[file]?.version })),
    images: [...proposal.images.keys()],
  };
  await fs.writeFile(join(root, "manifest.json"), JSON.stringify(manifest, null, 2));
  const contents = new Map(Object.entries(before.files).map(([file, value]) => [file, value.text]));
  for (const [file, text] of proposal.files) contents.set(file, text);
  for (const [file, text] of contents) {
    try {
      await fs.writeFile(join(staged, file), text, { flag: "wx" });
      if (proposal.files.has(file) && before.files[file]) {
        await fs.writeFile(join(root, "backup", file), before.files[file].text, { flag: "wx" });
      }
    } catch (error) {
      throw failure(error, file);
    }
  }
  return staged;
}

async function addImage(path: string, file: string, bytes: Uint8Array, undo: Undo[]) {
  if (await checkPath(path, file)) conflict(file);
  const first = await fs.mkdir(dirname(path), { recursive: true });
  if (first) {
    // recursive が作った範囲だけを下から片付ける。他の内容があればディレクトリごと残す。
    undo.push({ file, async restore() {
      for (let dir = dirname(path); ; dir = dirname(dir)) {
        try {
          await fs.rmdir(dir);
        } catch (error) {
          if (hasCode(error, "ENOTEMPTY")) return;
          throw error;
        }
        if (dir === first) return;
      }
    } });
  }
  const handle = await fs.open(path, "wx");
  let written = 0;
  try {
    undo.push({ file, async restore() {
      await checkPath(path, file);
      await checkFile(path, file, version(bytes.subarray(0, written)));
      await fs.unlink(path);
    } });
    while (written < bytes.length) {
      const { bytesWritten } = await handle.write(bytes, written);
      if (!bytesWritten) throw new Error("画像の書き込みが進みません");
      written += bytesWritten;
    }
  } finally {
    await handle.close();
  }
}

async function publish(
  dataRoot: string, root: string, file: string, previous: string | undefined, expected: string, undo: Undo[],
) {
  const staged = join(root, "staged", file);
  const backup = join(root, "backup", file);
  const path = join(dataRoot, file);
  await checkPath(path, file);
  if (previous) {
    const { mode } = await checkFile(path, file, previous);
    await fs.chmod(backup, mode & 0o777);
    await fs.chmod(staged, mode & 0o777);
    await fs.rename(staged, path);
  } else {
    // rename は既存のファイルを置換するため、新規登録には使わない。
    await fs.link(staged, path);
  }
  undo.push({ file, async restore() {
    await checkPath(path, file);
    await checkFile(path, file, expected);
    if (previous) await fs.rename(backup, path);
    else await fs.unlink(path);
  } });
}

async function rollback(undo: Undo[]) {
  const errors: Diagnostic[] = [];
  for (const { file, restore } of undo.reverse()) {
    try {
      await restore();
    } catch {
      errors.push({ severity: "error", file, reason: "保存前の状態に戻せませんでした" });
    }
  }
  return errors;
}

async function validateStaged(config: Config, staged: string, before: Snapshot) {
  try {
    return await snapshot({ ...config, dataRoot: staged }, "invalid");
  } catch (error) {
    // 複製と現物は写真を共有している。入力不備と判断する前に元の登録も再確認する。
    if (error instanceof SaveError && error.kind === "invalid") {
      await checkVersions(config.dataRoot, before.files);
      await snapshot(config, "conflict");
    }
    throw error;
  }
}

export async function commit(config: Config, before: Snapshot, proposal: Proposal) {
  const { dataRoot, photoRoot } = config;
  const root = join(dataRoot, journal);
  const undo: Undo[] = [];
  // 排他作成に失敗した場合は他の保存記録に触れない。
  try {
    await fs.mkdir(root, { mode: 0o700 });
  } catch (error) {
    throw failure(error, journal);
  }

  let file = journal;
  let saved: Snapshot | undefined;
  let problem: SaveError | undefined;
  try {
    const staged = await stage(root, before, proposal);
    for (const [name, bytes] of proposal.images) {
      file = name;
      await addImage(join(photoRoot, name), name, bytes, undo);
    }
    file = journal;
    const checked = await validateStaged(config, staged, before);
    await checkVersions(dataRoot, before.files);
    for (const name of proposal.files.keys()) {
      file = name;
      await publish(dataRoot, root, name, before.files[name]?.version, checked.files[name].version, undo);
    }
    await checkVersions(dataRoot, checked.files);
    for (const [name, bytes] of proposal.images) {
      await checkFile(join(photoRoot, name), name, version(bytes));
    }
    saved = checked;
  } catch (error) {
    problem = hasCode(error, "EEXIST")
      ? new SaveError("conflict", [{ severity: "error", file, reason: "同名のファイルがあります。再読み込みしてください" }])
      : failure(error, file);
    const errors = await rollback(undo);
    if (errors.length) {
      throw new SaveError("io", [...problem.diagnostics, ...errors, {
        severity: "error", file: journal, reason: "復旧が不完全です。退避と現物を手動で確認し、再読み込みしてください",
      }]);
    }
  }

  // 後片付けの途中で失敗しても、検証済みの内容は巻き戻さない。
  try {
    await fs.rm(root, { recursive: true });
  } catch {
    throw new SaveError("io", [...(problem?.diagnostics ?? []), {
      severity: "error", file: journal,
      reason: (saved ? "全て反映済みです。" : "未反映です。") + "保存記録を手動で確認し、再読み込みしてください",
    }]);
  }
  if (problem) throw problem;
  return saved!;
}
