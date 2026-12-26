import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

// loadConfig 後に未作成の祖先がリンクになっても、その先に mkdir しない。
async function ensureDirectory(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(path) === path) throw error;
    await ensureDirectory(dirname(path));
    await mkdir(path);
    return;
  }
  if (await realpath(path) !== path) throw new Error(path + " がリンクです");
}

async function regularFile(directory: string, name: string): Promise<boolean> {
  await ensureDirectory(directory);
  const path = join(directory, name);
  try {
    if (!(await lstat(path)).isFile()) throw new Error(path + " が通常ファイルではありません");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function save(directory: string, name: string, bytes: Buffer): Promise<void> {
  await regularFile(directory, name);
  // 既存ファイルがハードリンクでも、リンク先を切り詰めない。
  const tmp = join(directory, "." + randomUUID());
  const file = await open(tmp, "wx");
  try {
    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
    await rename(tmp, join(directory, name));
  } catch (error) {
    await unlink(tmp);
    throw error;
  }
}

function digest(key: string, bytes: Buffer): Buffer {
  return createHash("sha256").update(key).update(bytes).digest();
}

// 先頭 32 バイトにキーと WebP のダイジェストを持たせ、欠損・取り違えは再生成する。
export async function cachedResize(directory: string, key: string, create: () => Promise<Buffer>): Promise<Buffer> {
  if (await regularFile(directory, key)) {
    const record = await readFile(join(directory, key));
    const data = record.subarray(32);
    if (digest(key, data).equals(record.subarray(0, 32))) return data;
  }
  const data = await create();
  await save(directory, key, Buffer.concat([digest(key, data), data]));
  return data;
}
