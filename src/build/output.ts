import { createHash } from "node:crypto";
import { appendFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

// 既存の出力に利用者のファイルが追加・上書きされていたら、入れ替えを中止する。
// 出力の構成と内容を HTML 末尾に記録し、公開用ディレクトリに管理ファイルを増やさない。
async function stamp(root: string, html: string) {
  const hash = createHash("sha256").update(html);
  const paths = await readdir(root, { recursive: true, withFileTypes: true });
  const records: string[] = [];
  for (const entry of paths) {
    const path = join(entry.parentPath, entry.name);
    if (path === join(root, "index.html")) continue;
    if (!entry.isFile() && !entry.isDirectory()) throw new Error(path + " は生成物ではありません");
    const digest = entry.isFile() ? createHash("sha256").update(await readFile(path)).digest("hex") : null;
    records.push(JSON.stringify([path.slice(root.length), digest]));
  }
  hash.update(records.sort().join("\n"));
  return "\n<!-- avatar-wardrobe " + hash.digest("hex") + " -->";
}

async function replaceable(root: string) {
  const stats = await lstat(root).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stats) return false;
  if (!stats.isDirectory() || await realpath(root) !== root) throw new Error(root + " は出力に使えません");
  const entries = await readdir(root, { withFileTypes: true });
  if (!entries.length) return true;
  if (entries.some(e => e.name === "index.html" && e.isFile())) {
    const html = await readFile(join(root, "index.html"), "utf8");
    const marker = /\n<!-- avatar-wardrobe [a-f0-9]{64} -->$/.exec(html);
    if (marker && marker[0] === await stamp(root, html.slice(0, marker.index))) return true;
  }
  throw new Error(root + " に生成物以外のファイルまたは変更があります。空の出力先を指定してください");
}

export async function publish(outputRoot: string, generate: (dir: string) => Promise<void>) {
  const parent = dirname(outputRoot);
  await mkdir(parent, { recursive: true });
  if (await realpath(parent) !== parent) throw new Error(parent + " がリンクを含んでいます");
  const work = await mkdtemp(join(parent, ".wardrobe-"));
  const next = join(work, "site");
  const previous = join(work, "previous");
  let preserve = false;
  let published = false;
  try {
    await generate(next);
    const index = join(next, "index.html");
    await appendFile(index, await stamp(next, await readFile(index, "utf8")));
    const existing = await replaceable(outputRoot);
    if (existing) await rename(outputRoot, previous);
    try {
      await rename(next, outputRoot);
      published = true;
    } catch (error) {
      if (existing) {
        try {
          await rename(previous, outputRoot);
        } catch (cause) {
          preserve = true;
          throw new Error("出力の復元に失敗しました。前回の出力は " + previous + " にあります", { cause });
        }
      }
      throw error;
    }
  } finally {
    if (!preserve) {
      try {
        await rm(work, { recursive: true });
      } catch (cause) {
        const state = published ? "公開用ファイルの配置は完了しました。" : "";
        throw new Error(state + "作業ディレクトリを削除できませんでした " + work, { cause });
      }
    }
  }
}
