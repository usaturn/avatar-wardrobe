import {
  boothItemId, ProductIdSchema, ProductSchema,
  type Categories, type Diagnostic, type Product, type RowSource,
} from "../core/index.ts";

function register(index: Map<string, Set<string>>, key: string, value: string) {
  const group = index.get(key) ?? new Set<string>();
  group.add(value);
  index.set(key, group);
}

export function splitValues(text = ""): string[] {
  return [...new Set(text.split("|").map(item => item.trim()).filter(Boolean))];
}

export function productIndex(
  entries: Map<string, unknown> | undefined, categories: Categories | undefined, diagnostics: Diagnostic[],
) {
  const products: Product[] = [];
  const ids = new Map<string, Set<string>>();
  const numbers = new Map<string, Set<string>>();
  const names = new Map<string, Set<string>>();
  const validIds = new Set<string>();

  for (const [file, raw] of entries ?? []) {
    // URL と ID が食い違うファイルも、識別できた分は重複元として報告する。
    if (raw && typeof raw === "object") {
      const id = ProductIdSchema.safeParse("id" in raw ? raw.id : undefined);
      if (id.success) {
        register(ids, id.data, file);
        if (id.data.startsWith("booth-")) register(numbers, id.data.slice("booth-".length), file);
        if (file !== "products/" + id.data + ".json") {
          diagnostics.push({ severity: "error", file, reason: "ファイル名と ID が一致しません " + id.data });
        }
      }
      if ("url" in raw && typeof raw.url === "string") {
        const number = boothItemId(raw.url);
        if (number) register(numbers, number, file);
      }
    }
    if (raw === undefined) continue; // 読み取りエラーは呼び出し元で記録済み
    const result = ProductSchema.safeParse(raw);
    if (!result.success) {
      for (const issue of result.error.issues) {
        diagnostics.push({ severity: "error", file, reason: issue.path.join(".") + " " + issue.message });
      }
      continue;
    }
    const product = result.data;
    if (categories && !Object.hasOwn(categories, product.category)) {
      diagnostics.push({ severity: "error", file, reason: "未登録の分類 " + product.category });
    }
    products.push(product);
    validIds.add(product.id);
    for (const name of [product.name, ...product.aliases]) register(names, name.trim(), product.id);
  }

  for (const [label, index] of [["ID", ids], ["BOOTH 商品番号", numbers]] as const) {
    for (const [key, files] of index) {
      if (files.size < 2) continue;
      for (const file of files) {
        diagnostics.push({ severity: "error", file, reason: label + " が重複しています " + key });
      }
    }
  }

  // 読めない商品がある場合は、その商品の参照を誤って未登録と判定しない。
  const complete = products.length === entries?.size;
  function resolve(text: string | undefined, { file, line }: RowSource) {
    const resolved = new Set<string>();
    const unknownProducts: string[] = [];
    for (const token of splitValues(text)) {
      if (validIds.has(token)) {
        resolved.add(token);
        continue;
      }
      const candidates = names.get(token);
      if (!candidates) {
        unknownProducts.push(token);
        if (complete) {
          diagnostics.push({ severity: "warning", file, line, reason: "未登録の商品 " + token });
        }
      } else if (candidates.size > 1) {
        diagnostics.push({ severity: "error", file, line,
          reason: token + " は複数の商品に一致します。ID を指定してください " + [...candidates].join(", ") });
      } else {
        for (const id of candidates) resolved.add(id);
      }
    }
    return { products: [...resolved], unknownProducts };
  }

  return { products, resolve };
}
