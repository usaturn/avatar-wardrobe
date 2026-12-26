import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { z } from "zod";
import { boothItemId } from "../core/index.ts";

export interface Item {
  url: string;
  id: string;
}

// 取り込み結果に表示できる理由だけをこの型で伝える。
export class ImportFailure extends Error {}

export function itemUrl(raw: string, base?: string): Item | null {
  const text = raw.trim();
  if (!text || /[\s\\\x00-\x1f\x7f]/.test(text)) return null;
  if (!base && !/^https:\/\/[^/]/i.test(text)) return null;
  const url = URL.parse(text, base);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (url.hostname.split(".").some(label => !label)) return null;
  const number = boothItemId(url.href);
  return number ? { url: url.href, id: `booth-${number}` } : null;
}

function* jsonLd(parent: DefaultTreeAdapterTypes.ParentNode): Generator<unknown> {
  for (const node of parent.childNodes) {
    if (!("tagName" in node)) continue;
    if (node.tagName !== "script") {
      yield* jsonLd(node);
      continue;
    }
    const type = node.attrs.find(attr => attr.name === "type")?.value;
    if (type?.split(";")[0].trim().toLowerCase() !== "application/ld+json") continue;
    const text = node.childNodes.map(child => "value" in child ? child.value : "").join("");
    try {
      yield JSON.parse(text);
    } catch {
      // 別の script に有効な商品情報があるかもしれない。
    }
  }
}

function* products(value: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(value)) {
    for (const entry of value) yield* products(entry);
  } else if (value && typeof value === "object") {
    const entry = value as Record<string, unknown>;
    const type = entry["@type"];
    if (type === "Product" || (Array.isArray(type) && type.includes("Product"))) yield entry;
    yield* products(entry["@graph"]);
  }
}

const nonblank = z.string().trim().min(1);
const details = z.object({ name: nonblank, brand: z.object({ name: nonblank }) });

export function readProduct(html: string, id: string) {
  let differentId = false;
  let matchingId = false;
  for (const block of jsonLd(parse(html))) {
    for (const candidate of products(block)) {
      const item = typeof candidate.url === "string" && itemUrl(candidate.url);
      if (!item) continue;
      if (item.id !== id) {
        differentId = true;
        continue;
      }
      matchingId = true;
      const result = details.safeParse(candidate);
      if (result.success) {
        return { originalName: result.data.name, shop: result.data.brand.name, url: item.url };
      }
    }
  }
  throw new ImportFailure(differentId && !matchingId
    ? "販売ページの商品番号が一致しません"
    : "商品名、ショップ名、販売 URL を確認できませんでした");
}
