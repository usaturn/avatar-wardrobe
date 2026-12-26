import { ProductSchema, type ImportBooth, type ImportReport } from "../core/index.ts";
import { ImportFailure, itemUrl, readProduct, type Item } from "./product.ts";

async function fetchPage(item: Item, request: (url: string) => Promise<Response>): Promise<string> {
  let url = item.url;
  for (let redirects = 0; ; redirects++) {
    const response = await request(url);
    if (response.ok) return response.text();

    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      throw new ImportFailure(`商品ページの取得に失敗しました（HTTP ${response.status}）`);
    }
    if (redirects >= 3) throw new ImportFailure("転送回数の上限を超えました");
    const location = response.headers.get("location");
    const next = location && itemUrl(location, url);
    if (!next || next.id !== item.id) throw new ImportFailure("同じ商品の転送先を確認できません");
    url = next.url;
  }
}

export const importBooth: ImportBooth = async (rows, options) => {
  const report: ImportReport = { changes: [], skipped: [], failures: [] };
  const existing = new Map(options.existing.map(product => [product.id, product]));
  const refresh = new Set(options.refresh);
  // 送信した番号だけを記録する。未登録のまま失敗した場合は後続の行にも理由を返す。
  const sent = new Map<string, string | null>();

  for (const row of rows) {
    const item = itemUrl(row.url);
    if (!item) {
      report.failures.push({ url: row.url, reason: "BOOTH 商品ページの HTTPS URL を指定してください" });
      continue;
    }
    const { id } = item;
    const current = existing.get(id);
    const previous = sent.get(id);
    if (previous !== undefined) {
      if (previous === null) report.skipped.push(id);
      else report.failures.push({
        url: row.url,
        reason: `同じ商品を先の行で取得できなかったため再取得していません（${previous}）`,
      });
      continue;
    }
    if (current && !refresh.has(id)) {
      report.skipped.push(id);
      continue;
    }

    try {
      const category = current?.category ?? (row.category?.trim() || "accessory");
      if (!current && !Object.hasOwn(options.categories, category)) {
        throw new ImportFailure("指定のカテゴリーが辞書にありません");
      }
      const html = await fetchPage(item, async url => {
        if (sent.size) await options.wait(1000);
        sent.set(id, null);
        return options.fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
      });
      const details = readProduct(html, id);
      const result = ProductSchema.safeParse(current
        ? { ...current, ...details }
        : { id, ...details, name: row.name?.trim() || details.originalName, category, aliases: [] });
      if (!result.success) throw new ImportFailure("商品情報を辞書に登録できません");
      report.changes.push(current
        ? { kind: "updateProduct", id, product: result.data }
        : { kind: "addProduct", product: result.data });
    } catch (error) {
      const reason = error instanceof ImportFailure ? error.message : "商品ページを取得または読み取りできませんでした";
      if (!current && sent.has(id)) sent.set(id, reason);
      report.failures.push({ url: row.url, reason });
    }
  }
  return report;
};
