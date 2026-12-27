import { copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BuildSite } from "../core/index.ts";

// npm は依存をパッケージの外にも配置する。CLI から見えるものを Astro に渡す。
export const build: BuildSite = async config => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const { dependencies } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const modules = Object.keys(dependencies).map(name => {
    const manifest = findPackageJSON(name, import.meta.url);
    if (!manifest) throw new Error(name + " のインストール先が見つかりません");
    return { name, dir: dirname(manifest) };
  });

  // buildSite は自身の 2 階層上をプロジェクトとする。画面の TS も node_modules の外に置く。
  const project = await mkdtemp(join(tmpdir(), "wardrobe-site-"));
  try {
    for (const { name, dir } of modules) {
      const link = join(project, "node_modules", name);
      await mkdir(dirname(link), { recursive: true });
      await symlink(dir, link, "dir");
    }
    for (const dir of ["pages", "gallery", "core", "search"]) {
      await cp(join(root, "src", dir), join(project, "src", dir), { recursive: true });
    }
    const entry = join(project, "src/build/index.mjs");
    await mkdir(dirname(entry));
    await copyFile(new URL("./site.mjs", import.meta.url), entry);
    const { buildSite }: { buildSite: BuildSite } = await import(pathToFileURL(entry).href);
    return await buildSite(config);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
};
