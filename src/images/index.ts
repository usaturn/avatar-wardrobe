import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import sharp, { type Metadata } from "sharp";
import { ImagePathSchema, type Config, type Dataset, type ImageMap } from "../core/index.ts";
import { cachedResize, save } from "./cache.ts";
import { PngColors, needsColorConversion } from "./color.ts";
import { sanitize } from "./sanitize.ts";

const quality = 80;
const resizeVersion = 3; // 縮小や色変換の条件を変えたら更新する。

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
  // Sharp も Chromium も画素の後ろの eXIf は表示に適用しない。
  if (clean.format !== metadata.format || clean.width !== metadata.width || clean.height !== metadata.height ||
      (metadata.orientation !== undefined && clean.orientation !== metadata.orientation)) {
    throw new Error("撮影情報の除去で形式・寸法・向きが変わりました");
  }
  return { bytes, clean, inputHash: createHash("sha256").update(input).digest("hex"), icc: metadata.icc };
}

type Source = Awaited<ReturnType<typeof load>>;

async function resize(source: Source, max: number, config: Config, colors: PngColors) {
  const key = createHash("sha256").update(JSON.stringify([resizeVersion, quality, max, source.inputHash])).digest("hex");
  const { format, space } = source.clean;
  // Sharp は 16 ビット白黒の ICC を色変換に使わない。
  const renderPng = format === "png" &&
    ((space === "grey16" && !!source.icc) || needsColorConversion(source.bytes));
  // CMYK と白黒のプロファイルは RGB の WebP に付けられない。Sharp の既定の sRGB 変換を使う。
  const convert = renderPng || space === "cmyk" || space === "b-w" || space === "grey16";
  const cached = await cachedResize(join(config.cacheRoot, "images"), key, async () => {
    const bytes = renderPng ? await colors.toSrgb(source.bytes) : source.bytes;
    const image = sharp(bytes).autoOrient().resize(max, max, { fit: "inside" });
    if (!convert) image.keepIccProfile();
    return image.webp({ quality }).toBuffer();
  });
  // 旧版のキャッシュも公開前に必ず現在の除去処理に通す。
  const bytes = sanitize(cached, await sharp(cached).metadata());
  const clean = await sharp(bytes).metadata();
  const { width, height } = source.clean.autoOrient;
  // JPEG は読み込み時にも縮小・丸めが入る。短辺は復号した実寸を使う。
  if (clean.format !== "webp" || (clean.orientation ?? 1) !== 1 ||
      Math.max(clean.width, clean.height) !== max ||
      (width - height) * (clean.width - clean.height) < 0) {
    throw new Error("縮小後の形式・寸法・向きが不正です");
  }
  return { bytes, clean, icc: convert ? undefined : source.icc };
}

async function publish(directory: string, bytes: Buffer, clean: Metadata, icc?: Buffer) {
  if (icc ? !clean.icc?.equals(icc) : clean.icc) throw new Error("ICC が変わりました");
  // ヘッダーだけでは走査データなどの破損を検出できない。
  await sharp(bytes).raw().toBuffer();
  const name = createHash("sha256").update(bytes).digest("hex") + "." + (clean.format === "jpeg" ? "jpg" : clean.format);
  await save(directory, name, bytes);
  // 対象の Chromium は WebP の EXIF の向きを自然寸法に適用しない。
  const { width, height } = clean.format === "webp" ? clean : clean.autoOrient;
  return { path: "images/" + name, width, height };
}

export async function prepareImages(data: Dataset, config: Config): Promise<ImageMap> {
  const colors = new PngColors();
  try {
    return await prepare(data, config, colors);
  } finally {
    await colors.close();
  }
}

async function prepare(data: Dataset, config: Config, colors: PngColors): Promise<ImageMap> {
  const map: ImageMap = {};
  for (const photo of data.photos) {
    let current = photo.image;
    try {
      const original = await load(config.photoRoot, current);
      const output = join(config.outputRoot, "images");
      async function render(source: Source, max: number) {
        const { width, height, format } = source.clean;
        const result = format !== "webp" && Math.max(width, height) > max
          ? await resize(source, max, config, colors) : source;
        return publish(output, result.bytes, result.clean, result.icc);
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
