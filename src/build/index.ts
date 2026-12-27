import { symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "astro";
import { PublicIndexSchema, type BuildSite } from "../core/index.ts";
import { readSnapshot } from "../data/index.ts";
import { prepareImages } from "../images/index.ts";
import { makeIndex } from "../search/index.ts";
import { publish } from "./output.ts";

async function buildPage(dir: string, base: string) {
  const work = dirname(dir);
  const project = fileURLToPath(new URL("../../", import.meta.url));
  await symlink(join(project, "node_modules"), join(work, "node_modules"), "dir");
  const telemetry = process.env.ASTRO_TELEMETRY_DISABLED;
  process.env.ASTRO_TELEMETRY_DISABLED = "1";
  try {
    await build({
      root: project,
      configFile: false, output: "static", base, outDir: dir,
      publicDir: join(work, "empty"), cacheDir: join(work, "astro"),
      vite: {
        cacheDir: join(work, "vite"),
        // cwd の外へ出力する場合も、CSS を rename する両端を同じファイルシステムに置く。
        plugins: [{
          name: "wardrobe-prerender",
          configEnvironment(name) {
            if (name === "prerender") return { build: { outDir: join(work, "prerender") } };
          },
        }],
      },
      build: { inlineStylesheets: "never" }, logLevel: "error",
    });
  } finally {
    if (telemetry === undefined) delete process.env.ASTRO_TELEMETRY_DISABLED;
    else process.env.ASTRO_TELEMETRY_DISABLED = telemetry;
  }
}

export const buildSite: BuildSite = async config => {
  const { data, warnings } = await readSnapshot(config);
  for (const { file, line, reason } of warnings) {
    console.warn("警告", line === undefined ? file : file + ":" + line, reason);
  }

  await publish(config.outputRoot, async dir => {
    await buildPage(dir, config.base);
    const images = await prepareImages(data, { ...config, outputRoot: dir });
    const index = makeIndex(data, images);
    for (const photo of index.photos) {
      for (const image of Object.values(photo.images)) image.path = config.base + image.path;
    }
    await writeFile(join(dir, "photos.json"), JSON.stringify(PublicIndexSchema.parse(index)));
  });
  return { outputRoot: config.outputRoot, photoCount: data.photos.length, productCount: data.products.length };
};
