// 後続の機能を結合する前に使える、小さな入出力例。通信や書き込みは行わない。
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type {
  BuildResult, Dataset, Edit, Filter, ImageMap, ImportOptions, ImportReport, ImportRow,
  Photo, Product, PublicIndex, RowSource, SaveResult, Snapshot,
} from "../src/core/index.ts";
import { loadConfig, photoId } from "../src/core/node.ts";
import categories from "./data/categories.json" with { type: "json" };
import terms from "./data/terms.json" with { type: "json" };
import cape from "./data/products/booth-900000000001.json" with { type: "json" };
import pin from "./data/products/local-pin.json" with { type: "json" };

export const config = await loadConfig(join(import.meta.dirname, "config.json"));
export const products: Product[] = [cape, pin];
export const imports: ImportRow[] = [{ url: cape.url, category: cape.category, name: cape.name }];

const evening: Photo = {
  id: photoId("夕 空.png"), image: "夕 空.png", thumbnail: "mini.webp",
  products: [cape.id, pin.id], unknownProducts: [], tags: ["夜", "冬"],
  caption: "[[夜光糸]]で, 光る🌙", alt: "夕空の色見本",
};
const dawn: Photo = {
  id: photoId("dawn.jpg"), image: "dawn.jpg",
  products: [cape.id], unknownProducts: [], tags: ["朝"],
  caption: "夜明け <&>", alt: "朝の色見本",
};
export const data: Dataset = { products, categories, terms, photos: [evening, dawn] };

const files: Snapshot["files"] = {};
for (const file of readdirSync(config.dataRoot, { recursive: true, withFileTypes: true })) {
  if (!file.isFile()) continue;
  const path = join(file.parentPath, file.name);
  const bytes = readFileSync(path);
  files[path.slice(config.dataRoot.length + 1)] = {
    text: bytes.toString("utf8"), version: createHash("sha256").update(bytes).digest("hex"),
  };
}

// 手で選んだセルの原文範囲。表全体の読み込みと列位置の取得は #3 が担当する。
function source(file: string, cells: Record<string, string>): RowSource {
  const text = files[file].text;
  const columns: RowSource["columns"] = {};
  let offset = text.indexOf("\n") + 1;
  for (const [key, cell] of Object.entries(cells)) {
    const start = text.indexOf(cell, offset);
    if (start < 0) throw new Error(file + " にセルがありません: " + key);
    const end = start + cell.length;
    columns[key] = { start, end };
    offset = end;
  }
  return { file, line: 2, columns };
}

export const snapshot: Snapshot = {
  data, files, warnings: [],
  rows: {
    [evening.id]: source("photos/2026-12.csv", {
      image: evening.image, products: "月衣|local-pin", tags: "夜|冬",
      caption: '"' + evening.caption + '"', thumbnail: "mini.webp", alt: evening.alt,
    }),
    [dawn.id]: source("photos/2026-11-managed.tsv", {
      image: dawn.image, products: cape.name, tags: "朝", caption: dawn.caption, alt: dawn.alt,
    }),
  },
};

export const edits: Edit[] = [
  { kind: "updatePhoto", id: dawn.id, changes: { caption: "朝焼け" } },
  { kind: "updateProduct", id: pin.id, product: { ...pin, name: "一番星", aliases: [pin.name] } },
  { kind: "addPhoto", row: { image: "new.png", products: cape.id },
    bytes: readFileSync(join(config.photoRoot, evening.image)) },
];

export const options: ImportOptions = {
  existing: [pin], categories, refresh: [],
  fetch: async () => new Response(null, { status: 404 }), wait: async () => {},
};
export const report: ImportReport = {
  changes: [{ kind: "addProduct", product: cape }], skipped: [],
  failures: [{ url: "invalid", reason: "商品 URL を確認してください" }],
};
export const saved: SaveResult = {
  ok: true, versions: Object.fromEntries(Object.entries(files).map(([name, file]) => [name, file.version])),
};
export const failures: SaveResult[] = (["conflict", "outside", "invalid", "io"] as const).map(kind => ({
  ok: false, kind, diagnostics: [{ severity: "error", file: snapshot.rows[dawn.id].file, line: 2, reason: kind }],
}));
export function addedCount(proposal: ImportReport, result: SaveResult): number {
  return result.ok ? proposal.changes.filter(change => change.kind === "addProduct").length : 0;
}

export const images: ImageMap = {
  [evening.id]: {
    list: { path: "images/a-small.webp", width: 12, height: 8 },
    large: { path: "images/a.png", width: 36, height: 24 },
  },
  [dawn.id]: {
    list: { path: "images/b.jpg", width: 24, height: 36 },
    large: { path: "images/b.jpg", width: 24, height: 36 },
  },
};

export const index: PublicIndex = {
  categories, terms,
  products: [
    { id: cape.id, name: cape.name, shop: cape.shop, category: cape.category, url: cape.url, count: 2 },
    { id: pin.id, name: pin.name, shop: pin.shop, category: pin.category, count: 1 },
  ],
  photos: data.photos.map(({ id, products, unknownProducts, tags, caption, alt }) => ({
    id, products, unknownProducts, tags, caption, alt, images: images[id],
  })),
};
export const filter: Filter = { query: "", products: [cape.id], tags: ["夜"] };
export const built: BuildResult = {
  outputRoot: config.outputRoot, photoCount: index.photos.length, productCount: index.products.length,
};
