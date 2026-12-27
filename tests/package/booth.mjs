// 取り込みの子プロセスだけで読み込み、外部へ通信しない。
import { appendFile } from "node:fs/promises";

globalThis.fetch = async url => {
  if (process.env.EDIT_TERMS) await appendFile(process.env.EDIT_TERMS, "\n");
  if (url.endsWith("/900000000002")) return new Response(null, { status: 404 });
  const product = { "@type": "Product", url, name: process.env.ITEM_NAME, brand: { name: "架空の店" } };
  return new Response('<script type="application/ld+json">' + JSON.stringify(product) + "</script>");
};
