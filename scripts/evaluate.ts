import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup } from "../tests/acceptance/fixtures.ts";
import { browse, buildGallery, inspect } from "../tests/acceptance/gallery.ts";
import { measure } from "../tests/acceptance/measure.ts";
import { register } from "../tests/acceptance/registration.ts";

const dir = await mkdtemp(join(tmpdir(), "wardrobe-evaluation-"));
try {
  const { ok, results } = await measure({
    register: () => register(join(dir, "registration")),
    build: async () => {
      const config = await setup(join(dir, "gallery"));
      return { config, expected: await buildGallery(config) };
    },
    inspect: ({ config, expected }) => inspect(config, expected),
    browse: (viewport, { config, expected }) => browse(config, viewport, expected),
  });
  for (const [name, result] of Object.entries(results)) {
    console.log(name, result.status);
    if (result.status === "failed") console.error(result.error);
  }
  if (ok) {
    console.log("全項目合格。期待値との差異なし");
  } else {
    console.error("不合格。失敗した項目の後続手順と skipped の項目は未実施です。");
    process.exitCode = 1;
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
