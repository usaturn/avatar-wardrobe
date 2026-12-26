import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import sharp, { type Metadata } from "sharp";
import { ImagePathSchema, type Config, type Dataset, type ImageMap } from "../core/index.ts";
import { cachedResize, save } from "./cache.ts";
import { sanitize } from "./sanitize.ts";

const quality = 80;
const resizeVersion = 1; // 縮小や色変換の条件を変えたら更新する。

async function load(root: string, name: string) {
  const path = await realpath(join(root, ImagePathSchema.parse(name)));
  if (!path.startsWith(root + sep) || !(await stat(path)).isFile()) {
    throw new Error("写真ルート内の通常ファイルを指定してください");
  }
  const input = await readFile(path);
  if (input.readUInt16BE(0) !== 0xffd8 &&
      !input.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
      !(input.toString("latin1", 0, 4) === "RIFF" && input.toString("latin1", 8, 12) === "WEBP")) {
    throw new Error("JPEG・PNG・WebP 以外の形式です");
  }
  const metadata = await sharp(input).metadata();
  const bytes = sanitize(input, metadata);
  const clean = await sharp(bytes).metadata();
  // PNG の画素の後にあった向きは再構成後に初めて Sharp で読める。
  if (clean.format !== metadata.format || clean.width !== metadata.width || clean.height !== metadata.height ||
      (metadata.orientation !== undefined && clean.orientation !== metadata.orientation)) {
    throw new Error("撮影情報の除去で形式・寸法・向きが変わりました");
  }
  return { bytes, clean, inputHash: createHash("sha256").update(input).digest("hex"), icc: metadata.icc };
}

type Source = Awaited<ReturnType<typeof load>>;

async function resize(source: Source, max: number, config: Config) {
  const key = createHash("sha256").update(JSON.stringify([resizeVersion, quality, max, source.inputHash])).digest("hex");
  const cached = await cachedResize(join(config.cacheRoot, "images"), key, () =>
    sharp(source.bytes).autoOrient().resize(max, max, { fit: "inside" })
      .keepIccProfile().webp({ quality }).toBuffer());
  // 旧版のキャッシュも公開前に必ず現在の除去処理に通す。
  const bytes = sanitize(cached, await sharp(cached).metadata());
  const clean = await sharp(bytes).metadata();
  const { width, height } = source.clean.autoOrient;
  // 半画素は Sharp がどちらに丸めてもよい。長辺は厳密に上限に一致させる。
  const expected = (side: number) => Math.max(1, side * max / Math.max(width, height));
  if (clean.format !== "webp" || (clean.orientation ?? 1) !== 1 ||
      Math.max(clean.width, clean.height) !== max ||
      Math.abs(clean.width - expected(width)) > 0.5 || Math.abs(clean.height - expected(height)) > 0.5) {
    throw new Error("縮小後の形式・寸法・向きが不正です");
  }
  return { bytes, clean };
}

async function publish(directory: string, bytes: Buffer, clean: Metadata, icc?: Buffer) {
  if (icc ? !clean.icc?.equals(icc) : clean.icc) throw new Error("ICC が変わりました");
  // ヘッダーだけでは走査データなどの破損を検出できない。
  await sharp(bytes).raw().toBuffer();
  const name = createHash("sha256").update(bytes).digest("hex") + "." + (clean.format === "jpeg" ? "jpg" : clean.format);
  await save(directory, name, bytes);
  return { path: "images/" + name, ...clean.autoOrient };
}

export async function prepareImages(data: Dataset, config: Config): Promise<ImageMap> {
  const map: ImageMap = {};
  for (const photo of data.photos) {
    let current = photo.image;
    try {
      const original = await load(config.photoRoot, current);
      const output = join(config.outputRoot, "images");
      async function render(source: Source, max: number) {
        const { width, height, format } = source.clean;
        const result = format !== "webp" && Math.max(width, height) > max
          ? await resize(source, max, config) : source;
        return publish(output, result.bytes, result.clean, source.icc);
      }
      const large = await render(original, config.largeMax);
      current = photo.thumbnail || photo.image;
      const preview = current === photo.image ? original : await load(config.photoRoot, current);
      const reuse = preview === original && (original.clean.format === "webp" ||
        Math.max(large.width, large.height) <= config.listMax);
      const list = reuse ? large : await render(preview, config.listMax);
      map[photo.id] = { list, large };
    } catch (cause) {
      throw new Error(current + ": " + String(cause), { cause });
    }
  }
  return map;
}
