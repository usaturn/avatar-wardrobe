import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadConfig } from "../../src/core/node.ts";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "wardrobe-config-"));
  t.after(() => rm(root, { recursive: true }));
  const path = join(root, "config.json");
  await writeFile(path, "{}");
  const reject = async (value: object) => {
    await writeFile(path, JSON.stringify(value));
    await assert.rejects(loadConfig(path), (error: Error) =>
      error.message.includes(path) && Boolean(error.cause));
  };
  return { root, path, reject };
}

test("意図しない既定値への退避、無効な寸法、公開先の逸脱を拒否する", async t => {
  const { reject } = await fixture(t);
  await reject({ photoRoots: "originals" });
  await reject({ dataRoot: "  " });
  for (const listMax of [0, -1, 1.5, "10"]) await reject({ listMax });
  await reject({ listMax: 900, largeMax: 800 });
  for (const base of ["", "//external/", "/x?y/", "/../", "/%2e%2e/", "/a\\b/"]) {
    await reject({ base });
  }
});

test("作成前のルート同士でも一致と包含を検出し、設定自体も出力から保護する", async t => {
  const { reject, root } = await fixture(t);
  const keys = ["dataRoot", "photoRoot", "outputRoot", "cacheRoot"];
  for (const a of keys) {
    for (const b of keys) {
      if (a === b) continue;
      await reject({ [a]: "a", [b]: "a/b" });
      await reject({ [a]: "a", [b]: "a" });
    }
  }
  const separate = { dataRoot: "../inputs", photoRoot: "../originals" };
  await reject({ ...separate, outputRoot: ".", cacheRoot: "../cache" });
  await reject({ ...separate, cacheRoot: ".", outputRoot: "../out" });
  assert.deepEqual(await readdir(root), ["config.json"]);
});

test("リンク経由の重複、壊れたリンクや通常ファイルの下への出力を作成前に拒否する", async t => {
  const { reject, root, path } = await fixture(t);
  const photos = join(root, "originals");
  await mkdir(photos);
  await symlink(photos, join(root, "link"));
  await symlink("missing", join(root, "broken"));
  await reject({ photoRoot: photos, outputRoot: "link/new" });
  await reject({ outputRoot: "broken/new" });
  await reject({ outputRoot: join(path, "new") });
  assert.deepEqual(await readdir(photos), []);
});
