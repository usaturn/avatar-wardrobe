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
    const rendered = await this.page.evaluate(async url => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d", { colorSpace: "srgb" });
      if (!context) throw new Error("PNG の色変換ができません");
      context.drawImage(image, 0, 0);
      return canvas.toDataURL("image/png").split(",")[1];
    }, "data:image/png;base64," + png.toString("base64"));
    return Buffer.from(rendered, "base64");
  }

  async close(): Promise<void> {
    await this.browser?.close();
  }
}
