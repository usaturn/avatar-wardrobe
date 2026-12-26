import type { Browser, Page } from "playwright";

// sanitize で長さ・CRC を検査済みの PNG のみを受け取る。
// Sharp が色管理に使える ICC や標準の sRGB だけなら変換は不要。
export function needsColorConversion(png: Buffer): boolean {
  let standard = false;
  let other = false;
  for (let pos = 8; pos < png.length; pos += png.readUInt32BE(pos) + 12) {
    const type = png.toString("latin1", pos + 4, pos + 8);
    if (type === "IDAT") break;
    if (type === "iCCP" || type === "sRGB") standard = true;
    if (type === "cICP") return true;
    if (type === "cHRM" || (type === "gAMA" && png.readUInt32BE(pos + 8) !== 45455)) other = true;
  }
  return other && !standard;
}

// gAMA や原色の指定を解釈するのは閲覧時と同じ Chromium。
// 縮小キャッシュを作るときだけ、ビルド内で 1 ページを使い回す。
export class PngColors {
  private browser?: Browser;
  private page?: Page;

  async toSrgb(png: Buffer): Promise<Buffer> {
    if (!this.page) {
      const { chromium } = await import("playwright");
      this.browser = await chromium.launch();
      this.page = await this.browser.newPage();
    }
    // 8K PNG を一括で送ると Playwright の通信上限を超える。送受信とも分割する。
    const blockSize = 3 * 1024 * 1024;
    await using input = await this.page.evaluateHandle(() => [] as BlobPart[]);
    for (let pos = 0; pos < png.length; pos += blockSize) {
      const block = png.subarray(pos, pos + blockSize).toString("base64");
      await input.evaluate((parts, data) => { parts.push(Uint8Array.fromBase64(data)); }, block);
    }
    await using output = await input.evaluateHandle(async parts => {
      const image = new Image();
      image.src = URL.createObjectURL(new Blob(parts, { type: "image/png" }));
      try {
        await image.decode();
      } finally {
        URL.revokeObjectURL(image.src);
      }
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { colorSpace: "srgb" });
      if (!context) throw new Error("PNG の色変換ができません");
      context.drawImage(image, 0, 0);
      return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG に書き出せません")));
      });
    });
    const length = await output.evaluate(blob => blob.size);
    const blocks = [];
    for (let pos = 0; pos < length; pos += blockSize) {
      const block = await output.evaluate(async (blob, range) => {
        const bytes = await blob.slice(range.start, range.end).arrayBuffer();
        return new Uint8Array(bytes).toBase64();
      }, { start: pos, end: pos + blockSize });
      blocks.push(Buffer.from(block, "base64"));
    }
    return Buffer.concat(blocks);
  }

  async close(): Promise<void> {
    await this.browser?.close();
  }
}
