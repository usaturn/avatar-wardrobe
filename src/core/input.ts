import { z } from "zod";

const nonblank = z.string().refine(value => value.trim() !== "", "空欄にはできません");
const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/);

// z.record は __proto__ を検査前に除く。JSON の全項目を検査し、自前のプロパティとして復元する。
function dictionary(keys: z.ZodString) {
  return z.custom<Record<string, unknown>>(z.util.isPlainObject)
    .transform(value => new Map(Object.entries(value)))
    .pipe(z.map(keys, nonblank))
    .transform(entries => Object.fromEntries(entries));
}

export const CategoriesSchema = dictionary(key);
export const TermsSchema = dictionary(nonblank.regex(/^[^\[\]\r\n]+$/));
export type Categories = z.infer<typeof CategoriesSchema>;
export type Terms = z.infer<typeof TermsSchema>;

export const ProductIdSchema = z.string().regex(/^(?:booth-[1-9][0-9]*|local-[A-Za-z0-9][A-Za-z0-9_-]*)$/);
export type ProductId = z.infer<typeof ProductIdSchema>;

// 販売リンクの同一性を判定する。取り込み時の取得先・転送先の検査は呼び出し側で行う。
export function boothItemId(url: string): string | null {
  const parsed = URL.parse(url);
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) return null;
  const host = parsed.hostname.replace(/\.$/, "");
  if (host !== "booth.pm" && !host.endsWith(".booth.pm")) return null;
  return /^\/(?:[a-z]{2}(?:-[a-z]+)?\/)?items\/0*([1-9][0-9]*)\/?$/i.exec(parsed.pathname)?.[1] ?? null;
}

const saleUrl = z.url({ protocol: /^https?$/ }).regex(/^https?:\/\/[^/\\\s]+[^\s\\]*$/i);

export const ProductSchema = z.strictObject({
  id: ProductIdSchema,
  name: nonblank,
  originalName: nonblank,
  category: key,
  shop: z.string(),
  url: saleUrl.optional(),
  aliases: z.array(nonblank),
}).refine(({ id, url }) => {
  if (url === undefined) return true;
  const number = boothItemId(url);
  return id.startsWith("booth-") ? id === "booth-" + number : number === null;
}, { path: ["url"], message: "BOOTH 商品番号と ID が一致しません" });
export type Product = z.infer<typeof ProductSchema>;

export const ImagePathSchema = z.string()
  .regex(/\.(?:jpe?g|png|webp)$/i)
  .refine(path => !/[\\:\0]/.test(path) &&
    path.split("/").every(part => part !== "" && part !== "." && part !== ".."),
  "写真ルート内の相対パスを指定してください");

export const PhotoRowSchema = z.object({
  image: ImagePathSchema,
  products: z.string().optional(),
  tags: z.string().optional(),
  caption: z.string().optional(),
  thumbnail: ImagePathSchema.or(z.literal("")).optional(),
  alt: z.string().optional(),
}).catchall(z.string());
export type PhotoRow = z.infer<typeof PhotoRowSchema>;

// 取得できない URL も後続の行と一緒に読み、取り込み結果で個別に報告する。
export const ImportRowSchema = z.strictObject({
  url: nonblank,
  category: z.string().optional(),
  name: z.string().optional(),
});
export type ImportRow = z.infer<typeof ImportRowSchema>;

export function splitCaption(text: string): (string | { term: string })[] {
  const parts: (string | { term: string })[] = [];
  let offset = 0;
  for (const match of text.matchAll(/\[\[([^\[\]\r\n]+)\]\]/g)) {
    if (!match[1].trim()) continue;
    if (offset < match.index) parts.push(text.slice(offset, match.index));
    parts.push({ term: match[1] });
    offset = match.index + match[0].length;
  }
  if (offset < text.length) parts.push(text.slice(offset));
  return parts;
}
