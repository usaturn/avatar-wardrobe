import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { loadConfig, type Config } from "../core/node.ts";

function outsideModules(path: string) {
  if (path.split(sep).includes("node_modules")) {
    throw new Error(path + " は再インストール時に削除されます。node_modules の外を指定してください");
  }
}

// 未作成の末尾を除き、mkdir で既存のリンクをたどる前に確認する。
async function checkParent(path: string) {
  let parent = dirname(path);
  for (;;) {
    const info = await lstat(parent).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (info) {
      if (!info.isDirectory() || await realpath(parent) !== parent) {
        throw new Error(parent + " は初期化に使えません。リンクを含まないディレクトリを指定してください");
      }
      return;
    }
    parent = dirname(parent);
  }
}

async function seed(path: string, body: string) {
  try {
    await writeFile(path, body + "\n", { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!(await lstat(path)).isFile()) throw new Error(path + " は通常のファイルではありません");
  }
}

async function initialize({ dataRoot, photoRoot }: Config) {
  for (const dir of [dataRoot, join(dataRoot, "products"), join(dataRoot, "photos"), photoRoot]) {
    await mkdir(dir, { recursive: true });
    if (!(await lstat(dir)).isDirectory()) throw new Error(dir + " はディレクトリではありません");
  }
  const categories = { avatar: "アバター", outfit: "衣装", hair: "髪型", accessory: "小物" };
  await seed(join(dataRoot, "categories.json"), JSON.stringify(categories, null, 2));
  await seed(join(dataRoot, "terms.json"), "{}");
  await seed(join(dataRoot, "imports.tsv"), "url\tcategory\tname");
}

export async function configure(path: string, init: boolean): Promise<Config> {
  const file = resolve(path);
  outsideModules(file);
  if (init) {
    await checkParent(file);
    await mkdir(dirname(file), { recursive: true });
    await seed(file, "{}");
  }
  outsideModules(await realpath(file));
  const config = await loadConfig(file);
  // loadConfig はリンクを解決するため、指定された側のパスも確認する。
  const input = JSON.parse(new TextDecoder().decode(await readFile(file)));
  const roots = [
    ["dataRoot", "data"], ["photoRoot", "photos"], ["outputRoot", "dist"], ["cacheRoot", ".cache"],
  ] as const;
  for (const [key, fallback] of roots) {
    outsideModules(config[key]);
    const given = resolve(dirname(file), input[key] ?? fallback);
    outsideModules(given);
    if (init && given !== config[key]) throw new Error(given + " はリンクを含むため初期化できません");
  }
  if (init) await initialize(config);
  return config;
}
