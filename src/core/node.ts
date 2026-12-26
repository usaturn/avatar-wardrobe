import { createHash } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { ImagePathSchema } from "./input.ts";
import type { PhotoId } from "./public.ts";

const root = z.string().refine(value => value.trim() !== "" && !value.includes("\0"));
const ConfigSchema = z.strictObject({
  dataRoot: root.default("data"),
  photoRoot: root.default("photos"),
  outputRoot: root.default("dist"),
  cacheRoot: root.default(".cache"),
  base: z.string().regex(/^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*$/).default("/"),
  listMax: z.int().positive().default(480),
  largeMax: z.int().positive().default(1600),
}).refine(c => c.listMax <= c.largeMax, "一覧の上限が拡大用を超えています");

export type Config = z.infer<typeof ConfigSchema>;

// 未作成の末尾だけを外して実在する祖先を調べる。リンク切れは未作成とは区別する。
async function resolveRoot(path: string): Promise<string> {
  const tail: string[] = [];
  let current = path;
  for (;;) {
    try {
      await lstat(current);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || current === dirname(current)) throw error;
      tail.unshift(basename(current));
      current = dirname(current);
    }
  }
  const ancestor = await realpath(current);
  if (!(await stat(ancestor)).isDirectory()) throw new Error(current + " はディレクトリではありません");
  return join(ancestor, ...tail);
}

function contains(parent: string, child: string): boolean {
  const rest = relative(parent, child);
  return !isAbsolute(rest) && rest !== ".." && !rest.startsWith(".." + sep);
}

export async function loadConfig(path: string): Promise<Config> {
  try {
    const json = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
    const config = ConfigSchema.parse(JSON.parse(json));
    const roots = ["dataRoot", "photoRoot", "outputRoot", "cacheRoot"] as const;
    const directory = await realpath(dirname(path));
    for (const key of roots) {
      config[key] = await resolveRoot(resolve(directory, config[key]));
    }
    for (const a of roots) {
      for (const b of roots) {
        if (a !== b && contains(config[a], config[b])) throw new Error(a + " と " + b + " が重なります");
      }
    }
    const file = await realpath(path);
    for (const output of [config.outputRoot, config.cacheRoot]) {
      if (contains(output, file) || contains(output, join(directory, basename(path)))) {
        throw new Error("設定ファイルが出力またはキャッシュに含まれます");
      }
    }
    return config;
  } catch (cause) {
    throw new Error(path + ": " + String(cause), { cause });
  }
}

export function photoId(image: string): PhotoId {
  return createHash("sha256").update(ImagePathSchema.parse(image)).digest("hex");
}

export function managedTable(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return "photos/" + date.getFullYear() + "-" + month + "-managed.tsv";
}
