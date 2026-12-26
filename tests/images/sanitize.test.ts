import assert from "node:assert/strict";
import test from "node:test";
import { crc32 } from "node:zlib";
import { chromium } from "playwright";
import sharp from "sharp";
import { sanitize } from "../../src/images/sanitize.ts";

const marker = "fictional-visitor";
const pixels = Buffer.from(Array.from({ length: 24 * 15 * 4 }, (_, i) => (i * 17 + (i >> 4)) % 256));

function picture() {
  return sharp(pixels, { raw: { width: 24, height: 15, channels: 4 } });
}

function pngChunk(type: string, bytes: Buffer) {
  const chunk = Buffer.alloc(12 + bytes.length);
  chunk.writeUInt32BE(bytes.length);
  chunk.write(type, 4);
  bytes.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

for (const format of ["jpeg", "png", "webp"] as const) {
  test(format + " の圧縮済み画素と ICC、向きを保ち、撮影情報と末尾を除く", async () => {
    const original = await picture().withMetadata({ orientation: format === "png" ? 5 : 6 })
      .withExifMerge({ IFD0: { Artist: marker }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "40/1 20/1 10/1" } })
      .withXmp("<x:xmpmeta xmlns:x='adobe:ns:meta/'>" + marker + "</x:xmpmeta>")
      .toFormat(format).toBuffer();
    const input = Buffer.concat([original, Buffer.from(marker)]);
    const before = await sharp(input).metadata();
    assert.ok(before.icc && before.exif?.includes(marker));
    const output = sanitize(input, before);
    const after = await sharp(output).metadata();
    assert.equal(after.format, format);
    assert.equal(after.orientation, before.orientation);
    assert.deepEqual(after.icc, before.icc);
    assert.equal(after.xmp, undefined);
    assert.ok(!output.includes(marker));
    // TIFF の最初の IFD に Orientation 1 件だけ。GPS への参照も次の IFD もない。
    const tiff = after.exif!.subarray(after.exif!.indexOf("II"));
    assert.equal(tiff.readUInt16LE(tiff.readUInt32LE(4)), 1);
    assert.equal(tiff.readUInt32LE(tiff.length - 4), 0);
    const decode = (bytes: Buffer) => sharp(bytes).autoOrient().raw().toBuffer();
    assert.deepEqual(await decode(output), await decode(original));
    assert.deepEqual(input.subarray(0, original.length), original);
    const start = original.indexOf(format === "jpeg" ? Buffer.from([0xff, 0xda]) : format === "png" ? "IDAT" : "VP8 ");
    assert.ok(start > 0);
    assert.ok(output.includes(original.subarray(start, start + 40)));
  });
}

test("JPEG の JFIF 内の小画像とプログレッシブ走査間のコメントを除く", async () => {
  const jpeg = await picture().jpeg({ progressive: true }).toBuffer();
  const scan = Buffer.from([0xff, 0xda]);
  const second = jpeg.indexOf(scan, jpeg.indexOf(scan) + 2);
  assert.ok(second > 0);
  const miniature = Buffer.from("hiddenRGB");
  const header = Buffer.from("ffe000194a46494600010100000100010301", "hex");
  const input = Buffer.concat([jpeg.subarray(0, 2), header, miniature, jpeg.subarray(2, second),
    Buffer.from([0xff, 0xfe, 0, 2 + marker.length]), Buffer.from(marker), jpeg.subarray(second)]);
  const output = sanitize(input, await sharp(input).metadata());
  assert.ok(!output.includes(miniature) && !output.includes(marker));
  assert.deepEqual(await sharp(output).raw().toBuffer(), await sharp(jpeg).raw().toBuffer());
  assert.ok(output.includes(jpeg.subarray(second)));
});

test("PNG のテキストは落とし、CRC の破損やアニメーションは拒否する", async () => {
  const png = await picture().png().toBuffer();
  const meta = await sharp(png).metadata();
  const insert = (chunk: Buffer) => Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
  const text = pngChunk("tEXt", Buffer.from("Description\0" + marker));
  assert.ok(!sanitize(insert(text), meta).includes(marker));
  const broken = Buffer.from(png);
  broken[broken.indexOf("IDAT") + 5] ^= 1;
  assert.throws(() => sanitize(broken, meta));
  assert.throws(() => sanitize(insert(pngChunk("acTL", Buffer.alloc(8))), meta));
});

test("走査途中で切れた JPEG と不正な WebP の長さ・寸法、動画を拒否する", async () => {
  const jpeg = await picture().jpeg().toBuffer();
  const metadata = await sharp(jpeg).metadata();
  assert.throws(() => sanitize(jpeg.subarray(0, -4), metadata));
  const webp = await picture().webp().toBuffer();
  const meta = await sharp(webp).metadata();
  assert.throws(() => sanitize(webp.subarray(0, -2), meta));
  const flags = webp.indexOf("VP8X") + 8;
  const wrongSize = Buffer.from(webp);
  wrongSize[flags + 4]++;
  assert.throws(() => sanitize(wrongSize, meta));
  webp[flags] |= 2;
  assert.throws(() => sanitize(webp, meta));
});

test("PNG の画素データの後の eXIf も向きだけを残す", async () => {
  const bytes = await picture().withMetadata({ orientation: 8 })
    .withExifMerge({ IFD0: { Artist: marker } }).png().toBuffer();
  const pos = bytes.indexOf("eXIf") - 4;
  const end = pos + bytes.readUInt32BE(pos) + 12;
  const moved = Buffer.concat([bytes.subarray(0, pos), bytes.subarray(end, -12),
    bytes.subarray(pos, end), bytes.subarray(-12)]);
  const result = sanitize(moved, await sharp(moved).metadata());
  // Sharp は IDAT より後ろの eXIf を読まない。検査用に先頭へ移し、残した向きを復号する。
  const offset = result.indexOf("eXIf") - 4;
  assert.ok(offset > 0);
  const next = offset + result.readUInt32BE(offset) + 12;
  const readable = Buffer.concat([result.subarray(0, 33), result.subarray(offset, next),
    result.subarray(33, offset), result.subarray(next)]);
  assert.equal((await sharp(readable).metadata()).orientation, (await sharp(bytes).metadata()).orientation);
  assert.ok(!result.includes(marker));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const display = (png: Buffer) => page.evaluate(async url => {
      const image = new Image();
      image.src = url;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, "data:image/png;base64," + png.toString("base64"));
    assert.deepEqual(await display(result), await display(moved));
  } finally {
    await browser.close();
  }
});
