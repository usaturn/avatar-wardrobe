import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { exercise } from "./installed.ts";

test("配布物だけで初期化・登録・ビルドし、再導入後も同じ写真を検索できる", async t => {
  const dir = await mkdtemp(join(tmpdir(), "wardrobe-pack-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const packed = execFileSync("npm", ["pack", "--json", "--pack-destination", dir], { encoding: "utf8" });
  const [{ filename }] = JSON.parse(packed);
  await exercise(t, join(dir, filename));
});
