import { join } from "node:path";
import { z } from "zod";
import {
  PhotoRowSchema, ProductIdSchema, ProductSchema,
  type Config, type Edit, type PhotoRow, type Product, type Snapshot,
} from "../core/index.ts";
import { photoId } from "../core/node.ts";
import { productIndex, splitValues } from "../data/products.ts";
import { readTable } from "../data/table.ts";
import { checkPath, conflict, fail } from "./files.ts";
import { editTable } from "./table.ts";

const changes = z.strictObject(PhotoRowSchema.shape).omit({ image: true });
const schema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("addProduct"), product: ProductSchema }),
  z.strictObject({ kind: z.literal("updateProduct"), id: ProductIdSchema, product: ProductSchema }),
  z.strictObject({ kind: z.literal("addPhoto"), row: PhotoRowSchema, bytes: z.instanceof(Uint8Array) }),
  z.strictObject({ kind: z.literal("updatePhoto"), id: z.string(), changes }),
]);

async function checkImage(root: string, name: unknown) {
  if (typeof name !== "string" || !name) return;
  if (/[\\:\0]/.test(name) || name.split("/").some(part => !part || part === "." || part === "..")) {
    fail("outside", ".", "写真ルート内の相対パスを指定してください");
  }
  await checkPath(join(root, name), name);
}

export async function validate(config: Config, edits: Edit[]) {
  if (!Array.isArray(edits)) fail("invalid", ".", "編集の配列が必要です");
  const targets = new Set<string>();
  for (const edit of edits) {
    if (edit?.kind === "addPhoto") {
      await checkImage(config.photoRoot, edit.row?.image);
      await checkImage(config.photoRoot, edit.row?.thumbnail);
    } else if (edit?.kind === "updatePhoto") {
      await checkImage(config.photoRoot, edit.changes?.thumbnail);
    }
    const parsed = schema.safeParse(edit);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      fail("invalid", ".", issue.path.join(".") + " " + issue.message);
    }
    let target: string;
    if ("product" in edit) {
      target = "products/" + edit.product.id + ".json";
      if ("id" in edit && edit.id !== edit.product.id) fail("invalid", target, "商品 ID は変更できません");
    } else {
      if (edit.kind === "addPhoto" && !edit.bytes.length) fail("invalid", edit.row.image, "画像が空です");
      const values = edit.kind === "addPhoto" ? edit.row : edit.changes;
      for (const [key, value] of Object.entries(values)) {
        if (value === undefined) continue;
        if (!key || key !== key.trim() || !key.isWellFormed() || typeof value !== "string" || !value.isWellFormed()) {
          fail("invalid", ".", "写真の列名か値が不正です");
        }
      }
      target = edit.kind === "addPhoto" ? photoId(edit.row.image) : edit.id;
    }
    if (targets.has(target)) fail("invalid", target, "同じ対象が複数回指定されています");
    targets.add(target);
  }
}

type Updates = Map<number, Partial<PhotoRow>>;
export interface Proposal {
  files: Map<string, string>;
  images: Map<string, Uint8Array>;
}

// 商品 ID は別名より優先される。改名だけでなく新商品の追加でも、過去の解決先が変わり得る。
function checkReferences(before: Snapshot, products: Map<string, Product>, updates: Map<string, Updates>) {
  const entries = new Map(before.data.products.map(p => ["products/" + p.id + ".json", p]));
  const previous = productIndex(entries, before.data.categories, []);
  const next = productIndex(products, before.data.categories, []);
  for (const [file, { text }] of Object.entries(before.files)) {
    if (!file.startsWith("photos/")) continue;
    for (const { values, source } of readTable(text, file, "photos", [])) {
      const changed = updates.get(file)?.get(source.line)?.products;
      const retained = changed === undefined ? undefined : new Set(splitValues(changed));
      for (const token of splitValues(values.products)) {
        if (retained && !retained.has(token)) continue;
        const [id] = previous.resolve(token, source).products;
        if (id && id !== next.resolve(token, source).products[0]) {
          fail("invalid", file, "登録済みの商品との対応が変わります " + token, source.line);
        }
      }
    }
  }
}

export function propose(before: Snapshot, edits: Edit[], destination: string): Proposal {
  const files = new Map<string, string>();
  const images = new Map<string, Uint8Array>();
  const updates = new Map<string, Updates>();
  const additions: PhotoRow[] = [];
  const products = new Map(before.data.products.map(p => ["products/" + p.id + ".json", p]));

  for (const edit of edits) {
    if ("product" in edit) {
      const file = "products/" + edit.product.id + ".json";
      const old = products.get(file);
      if (edit.kind === "addProduct" && old) conflict(file);
      if (edit.kind === "updateProduct" && !old) fail("invalid", file, "商品がありません");
      const product = { ...edit.product };
      if (old && old.name !== product.name && !product.aliases.includes(old.name)) {
        product.aliases = [...product.aliases, old.name];
      }
      products.set(file, product);
      files.set(file, JSON.stringify(product, null, 2) + "\n");
    } else if (edit.kind === "addPhoto") {
      if (Object.hasOwn(before.rows, photoId(edit.row.image))) conflict(edit.row.image);
      images.set(edit.row.image, edit.bytes);
      additions.push(edit.row);
      if (!updates.has(destination)) updates.set(destination, new Map());
    } else {
      if (!Object.hasOwn(before.rows, edit.id)) fail("invalid", edit.id, "写真がありません");
      const { file, line } = before.rows[edit.id];
      const rows = updates.get(file) ?? new Map();
      rows.set(line, edit.changes);
      updates.set(file, rows);
    }
  }

  if (files.size) checkReferences(before, products, updates);
  for (const [file, changes] of updates) {
    const rows = Object.values(before.rows).filter(row => row.file === file);
    const original = before.files[file]?.text;
    const text = editTable(file, original, rows, changes, file === destination ? additions : []);
    if (original !== text) files.set(file, text);
  }
  return { files, images };
}
