import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { importBooth } from "../booth/index.ts";
import {
  boothItemId, ImagePathSchema, PhotoIdSchema, ProductIdSchema, ProductSchema,
  type Config, type Edit, type ImportOptions, type ImportReport, type ImportRow, type Product, type Snapshot,
} from "../core/index.ts";
import { readSnapshot } from "../data/index.ts";
import { sanitize } from "../images/sanitize.ts";
import { saveEdits } from "../store/index.ts";

export type BoothIO = Pick<ImportOptions, "fetch" | "wait">;

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function invalid(message: string): never {
  throw new RequestError(400, message);
}

function version({ files }: Snapshot) {
  const entries = Object.keys(files).sort().map(path => [path, files[path].version]);
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

export async function getState(config: Config) {
  const snapshot = await readSnapshot(config);
  const { categories, products, photos } = snapshot.data;
  return { categories, products, photos, warnings: snapshot.warnings, version: version(snapshot) };
}

const common = { version: z.string() };
const { name, category, aliases, shop, url } = ProductSchema.shape;
const fields = { products: z.array(ProductIdSchema), tags: z.string(), caption: z.string() };
const command = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common, kind: z.literal("addProduct"), name, category, aliases, shop: shop.default(""), url,
    number: z.string().regex(/^0*[1-9]\d*$/, "正の整数で入力してください").optional(),
  }),
  z.strictObject({ ...common, kind: z.literal("updateProduct"), id: ProductIdSchema, name, category, aliases }),
  z.strictObject({ ...common, kind: z.literal("import"), category, urls: z.array(z.string().trim().min(1)).min(1) }),
  z.strictObject({ ...common, kind: z.literal("refresh"), id: ProductIdSchema }),
  z.strictObject({
    ...common, kind: z.literal("addPhoto"), ...fields,
    image: ImagePathSchema.refine(value => !value.includes("/"), "フォルダーを含めずファイル名を指定してください"),
  }),
  z.strictObject({ ...common, kind: z.literal("updatePhoto"), id: PhotoIdSchema, changes: z.strictObject(fields).partial() }),
]);
type Command = z.infer<typeof command>;

function parse(value: FormDataEntryValue | null): Command {
  if (typeof value !== "string") invalid("操作を指定してください。");
  let input: unknown;
  try {
    input = JSON.parse(value);
  } catch {
    invalid("操作を読み取れません。");
  }
  const parsed = command.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    invalid(issue.path.join(".") + " を確認してください。" + issue.message);
  }
  return parsed.data;
}

function newProduct({ number, name, category, aliases, url, shop }: Extract<Command, { kind: "addProduct" }>): Product {
  const supplied = number?.replace(/^0+/, "");
  const fromUrl = url && boothItemId(url);
  if (supplied && url && supplied !== fromUrl) invalid("BOOTH 商品番号と販売 URL が一致しません。");
  const item = supplied || fromUrl;
  const id = item ? "booth-" + item : "local-" + randomUUID();
  return { id, name, category, aliases, shop, originalName: name, ...(url && { url }) };
}

async function prepare(
  input: Command, file: File | null, { data }: Snapshot, io: BoothIO,
): Promise<{ changes: Edit[]; report?: ImportReport }> {
  if ("category" in input && !Object.hasOwn(data.categories, input.category)) invalid("カテゴリーを選んでください。");
  function product(id: string) {
    return data.products.find(p => p.id === id) ?? invalid("登録済みの商品を選んでください。");
  }
  switch (input.kind) {
    case "import":
    case "refresh": {
      let rows: ImportRow[];
      const refresh: string[] = [];
      if (input.kind === "import") {
        rows = input.urls.map(url => ({ url, category: input.category }));
      } else {
        const { id, category } = product(input.id);
        if (!id.startsWith("booth-")) invalid("BOOTH 商品だけ再取得できます。");
        rows = [{ url: "https://booth.pm/ja/items/" + id.slice("booth-".length), category }];
        refresh.push(id);
      }
      const report = await importBooth(rows, {
        ...io, existing: data.products, categories: data.categories, refresh,
      });
      return { changes: report.changes, report };
    }
    case "addProduct": {
      const added = newProduct(input);
      if (data.products.some(p => p.id === added.id)) {
        invalid("この BOOTH 商品は登録済みです。商品一覧から " + added.id + " を選んで編集してください。");
      }
      return { changes: [{ kind: input.kind, product: added }] };
    }
    case "updateProduct": {
      const { id, name, category, aliases } = input;
      return { changes: [{ kind: input.kind, id, product: { ...product(id), name, category, aliases } }] };
    }
    case "addPhoto": {
      if (!file?.size) invalid("写真を1枚選んでください。");
      const { image, products, tags, caption } = input;
      products.forEach(product);
      const bytes = Buffer.from(await file.arrayBuffer());
      try {
        // 公開側と同じ形式検査とデコードを行う。写真ルートには元のバイト列を保存する。
        const clean = sanitize(bytes, await sharp(bytes).metadata());
        await sharp(clean).stats();
      } catch {
        invalid("写真を読み取れません。JPEG・PNG・WebP の静止画を選んでください。");
      }
      const row = { image, products: products.join("|"), tags, caption };
      return { changes: [{ kind: input.kind, row, bytes }] };
    }
    case "updatePhoto": {
      const photo = data.photos.find(p => p.id === input.id) ?? invalid("登録済みの写真を選んでください。");
      const { products, ...changes } = input.changes;
      products?.forEach(product);
      const row = products ? { ...changes, products: [...products, ...photo.unknownProducts].join("|") } : changes;
      return { changes: [{ kind: input.kind, id: input.id, changes: row }] };
    }
  }
}

export async function save(config: Config, form: FormData, io: BoothIO) {
  const input = parse(form.get("data"));
  const file = form.get("file");
  const expectedFiles = input.kind === "addPhoto" ? 1 : 0;
  if (typeof file === "string" || form.getAll("file").length !== expectedFiles) {
    invalid("写真の追加時だけファイルを1件指定してください。");
  }
  const before = await readSnapshot(config);
  if (version(before) !== input.version) throw new RequestError(409, "画面を開いた後に登録内容が変わりました。");
  const { changes, report } = await prepare(input, file, before, io);
  const result = changes.length ? await saveEdits(config, before, changes) : { ok: true } as const;
  const counts = report && {
    added: result.ok ? changes.filter(c => c.kind === "addProduct").length : 0,
    updated: result.ok ? changes.filter(c => c.kind === "updateProduct").length : 0,
    skipped: report.skipped.length, failures: report.failures,
  };
  if (result.ok) return { status: 200, body: { ok: true, report: counts } };
  const status = { invalid: 400, conflict: 409, outside: 403, io: 500 }[result.kind];
  return { status, body: { ...result, report: counts } };
}
