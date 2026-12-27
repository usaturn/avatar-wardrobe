import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { loadConfig } from "../../src/core/node.ts";

export async function sample(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), "衣装 テスト-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  // 設定を省略した CLI も利用者の private/ に触れずに起動する。
  await symlink(resolve("node_modules"), join(cwd, "node_modules"), "dir");
  for (const name of ["config.json", "data", "photos"]) {
    await cp(join("samples", name), join(cwd, "private", name), { recursive: true });
  }
  const path = join(cwd, "private/config.json");
  return { cwd, path, config: await loadConfig(path) };
}

export function cli(cwd: string, script: "build" | "import", ...args: string[]) {
  const result = spawnSync("npx", ["--no-install", "tsx", resolve("scripts", script + ".ts"), ...args], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1", npm_config_offline: "true" },
  });
  if (result.error) throw result.error;
  return result;
}

export function expectFailure(result: ReturnType<typeof cli>) {
  assert.ok(typeof result.status === "number" && result.status !== 0);
  assert.ok(result.stderr.trim());
}
