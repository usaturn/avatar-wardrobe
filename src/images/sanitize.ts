import { crc32, deflateSync } from "node:zlib";
import type { Metadata } from "sharp";

function check(valid: boolean, reason: string): void {
  if (!valid) throw new Error(reason);
}

// 元の IFD は GPS やサムネイルへの参照を含み得る。Orientation (SHORT) だけを新しく書く。
function orientationTiff(orientation: number): Buffer {
  check(Number.isInteger(orientation) && orientation >= 1 && orientation <= 8, "不正な EXIF の向き");
  const tiff = Buffer.from("49492a0008000000010012010300010000000000000000000000", "hex");
  tiff.writeUInt16LE(orientation, 18);
  return tiff;
}

export function sanitize(input: Buffer, metadata: Metadata): Buffer {
  const tiff = metadata.orientation === undefined ? undefined : orientationTiff(metadata.orientation);
  const { format, icc } = metadata;
  switch (format) {
    case "jpeg": return jpeg(input, icc, tiff);
    case "png": return png(input, icc, tiff);
    case "webp": return webp(input, icc, tiff);
    default: throw new Error("未対応の画像形式 " + format);
  }
}

function segment(marker: number, body: Buffer): Buffer {
  const header = Buffer.from([0xff, marker, 0, 0]);
  header.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([header, body]);
}

// 圧縮データ中の FF00 と再開マーカーは走査の終端ではない。
function scanEnd(input: Buffer, offset: number): number {
  for (;;) {
    const start = input.indexOf(0xff, offset);
    if (start < 0) throw new Error("JPEG の走査が途中で切れています");
    offset = start + 1;
    while (input[offset] === 0xff) offset++;
    const code = input[offset++];
    if (code !== 0 && !(code >= 0xd0 && code <= 0xd7)) return start;
  }
}

function jpeg(input: Buffer, icc?: Buffer, tiff?: Buffer): Buffer {
  check(input.readUInt16BE(0) === 0xffd8, "JPEG の開始マーカーがありません");
  const headers = [input.subarray(0, 2)];
  const parts: Buffer[] = [];
  if (tiff) parts.push(segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0"), tiff])));
  if (icc) {
    const size = 65533 - 14;
    const count = Math.ceil(icc.length / size);
    check(count <= 255, "JPEG の ICC が大きすぎます");
    for (let i = 0; i < count; i++) {
      parts.push(segment(0xe2, Buffer.concat([Buffer.from("ICC_PROFILE\0"), Buffer.from([i + 1, count]),
        icc.subarray(i * size, (i + 1) * size)])));
    }
  }
  let pos = 2;
  while (pos < input.length) {
    const start = pos;
    check(input[pos] === 0xff, "JPEG マーカーが不正です");
    while (input[pos] === 0xff) pos++;
    const marker = input[pos++];
    if (marker === 0xd9) return Buffer.concat([...headers, ...parts, input.subarray(start, pos)]);
    const length = input.readUInt16BE(pos);
    check(length >= 2 && pos + length <= input.length, "JPEG セグメント長が不正です");
    const body = input.subarray(pos + 2, pos + length);
    pos += length;
    if (marker === 0xe0 && body.subarray(0, 5).equals(Buffer.from("JFIF\0"))) {
      // 解像度・埋め込みサムネイルを含まない JFIF。
      headers.push(segment(marker, Buffer.from("4a46494600010100000100010000", "hex")));
    } else if (marker === 0xee && body.subarray(0, 5).equals(Buffer.from("Adobe"))) {
      check(body.length >= 12, "Adobe セグメントが不正です");
      parts.push(segment(marker, body.subarray(0, 12)));
    } else if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef)) {
      continue;
    } else {
      // DCT フレーム、ハフマン表、量子化表、再開間隔、各走査のみ。
      check([0xc0, 0xc1, 0xc2, 0xc4, 0xdb, 0xdd, 0xda].includes(marker), "未対応の JPEG マーカー");
      if (marker === 0xda) pos = scanEnd(input, pos);
      parts.push(input.subarray(start, pos));
    }
  }
  throw new Error("JPEG の終端がありません");
}

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

// Sharp のヘッダー読み込みには IDAT 後の eXIf が含まれない。
// IFD0 の Orientation だけを読み、他の IFD への参照はたどらない。
function pngOrientation(bytes: Buffer): Buffer | undefined {
  const order = bytes.toString("latin1", 0, 2);
  check(order === "II" || order === "MM", "PNG の EXIF バイト順が不正です");
  const read = (pos: number, size = 2) =>
    order === "II" ? bytes.readUIntLE(pos, size) : bytes.readUIntBE(pos, size);
  check(read(2) === 42, "PNG の TIFF ヘッダーが不正です");
  const offset = read(4, 4);
  const count = read(offset);
  for (let i = 0; i < count; i++) {
    const pos = offset + 2 + 12 * i;
    if (read(pos) !== 0x112) continue;
    check(read(pos + 2) === 3 && read(pos + 4, 4) === 1, "PNG の向きの形式が不正です");
    return orientationTiff(read(pos + 8));
  }
}

function png(input: Buffer, icc?: Buffer, tiff?: Buffer): Buffer {
  const parts = [input.subarray(0, 8)];
  let exifPosition = 2;
  for (let pos = 8; pos < input.length;) {
    const length = input.readUInt32BE(pos);
    const end = pos + length + 12;
    check(end <= input.length, "PNG チャンク長が不正です");
    const type = input.toString("latin1", pos + 4, pos + 8);
    check(crc32(input.subarray(pos + 4, end - 4)) === input.readUInt32BE(end - 4), "PNG の CRC が不正です");
    check(!["acTL", "fcTL", "fdAT"].includes(type), "アニメーション PNG には対応していません");
    if (type === "IHDR") {
      check(pos === 8 && length === 13, "PNG のヘッダーが不正です");
      parts.push(input.subarray(pos, end));
      if (icc) parts.push(pngChunk("iCCP", Buffer.concat([Buffer.from("icc\0\0"), deflateSync(icc)])));
    } else if (type === "eXIf" && !tiff) {
      // IDAT 後の向きを先頭に移すと、Chromium が原本では行わない回転を適用する。
      exifPosition = parts.length;
      tiff = pngOrientation(input.subarray(pos + 8, end - 4));
    } else if (type === "gAMA" || type === "cHRM" || type === "sRGB" || type === "cICP") {
      // ICC 以外で指定された表示色。可変長の情報をここに混ぜない。
      const sizes = { gAMA: 4, cHRM: 32, sRGB: 1, cICP: 4 };
      check(length === sizes[type], "PNG の色指定の長さが不正です");
      parts.push(input.subarray(pos, end));
    } else if (["PLTE", "tRNS", "IDAT", "IEND"].includes(type)) {
      parts.push(input.subarray(pos, end));
      if (type === "IEND") {
        check(length === 0, "PNG の終端が不正です");
        if (tiff) parts.splice(exifPosition, 0, pngChunk("eXIf", tiff));
        return Buffer.concat(parts);
      }
    } else {
      check((input[pos + 4] & 32) !== 0, "未対応の PNG 必須チャンク");
    }
    pos = end;
  }
  throw new Error("PNG の終端がありません");
}

function riffChunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(type);
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
}

function frameSize(type: string, body: Buffer): [number, number] {
  if (type === "VP8L") {
    const packed = body.readUInt32LE(1);
    return [(packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1];
  }
  return [body.readUInt16LE(6) & 0x3fff, body.readUInt16LE(8) & 0x3fff];
}

function webp(input: Buffer, icc?: Buffer, tiff?: Buffer): Buffer {
  const end = input.readUInt32LE(4) + 8;
  check(end <= input.length, "WebP の RIFF 長が不正です");
  const parts: Buffer[] = [];
  let canvas: Buffer | undefined;
  let frame: [number, number] | undefined;
  for (let pos = 12; pos < end;) {
    const type = input.toString("latin1", pos, pos + 4);
    const length = input.readUInt32LE(pos + 4);
    const next = pos + 8 + length + length % 2;
    check(next <= end, "WebP チャンク長が不正です");
    const body = input.subarray(pos + 8, pos + 8 + length);
    check(type !== "ANIM" && type !== "ANMF", "アニメーション WebP には対応していません");
    if (type === "VP8X") {
      check(!canvas && pos === 12 && length === 10, "WebP のヘッダーが不正です");
      check(!(body[0] & 2), "アニメーション WebP には対応していません");
      canvas = Buffer.from(body);
    } else if (type === "VP8 " || type === "VP8L" || type === "ALPH") {
      check(!frame, "WebP のフレームが重複しています");
      if (type !== "ALPH") frame = frameSize(type, body);
      parts.push(riffChunk(type, body));
    }
    pos = next;
  }
  if (!frame) throw new Error("WebP の画像がありません");
  if (canvas) {
    check(canvas.readUIntLE(4, 3) + 1 === frame[0] && canvas.readUIntLE(7, 3) + 1 === frame[1],
      "WebP のキャンバスと画像の寸法が異なります");
    // 透過のみ元の指定を維持。予約ビットと XMP・アニメーションのフラグも消す。
    canvas.fill(0, 1, 4);
    canvas[0] = (canvas[0] & 0x10) | (icc ? 0x20 : 0) | (tiff ? 8 : 0);
    if (icc) parts.unshift(riffChunk("ICCP", icc));
    parts.unshift(riffChunk("VP8X", canvas));
    if (tiff) parts.push(riffChunk("EXIF", tiff));
  } else {
    check(!icc && !tiff, "WebP の拡張ヘッダーがありません");
  }
  const header = Buffer.from("RIFF\0\0\0\0WEBP");
  const result = Buffer.concat([header, ...parts]);
  result.writeUInt32LE(result.length - 8, 4);
  return result;
}
