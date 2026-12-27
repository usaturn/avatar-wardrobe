import { chmod, copyFile } from "node:fs/promises";
import { build } from "esbuild";

const outdir = "scripts/package/dist";
await build({
  entryPoints: { cli: "src/cli/index.ts", site: "src/build/index.ts" },
  outdir,
  outExtension: { ".js": ".mjs" },
  platform: "node",
  target: "node24",
  format: "esm",
  bundle: true,
  packages: "external",
});
await chmod(outdir + "/cli.mjs", 0o755);
for (const file of ["index.html", "admin.css", "client.js"]) {
  await copyFile("src/admin/" + file, outdir + "/" + file);
}
