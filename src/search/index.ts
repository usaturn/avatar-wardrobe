import {
  ImageMapSchema, PublicIndexSchema,
  type DecodeFilter, type EncodeFilter, type MakeIndex, type ProductId, type Select,
} from "../core/index.ts";

export const makeIndex: MakeIndex = (data, images) => {
  // 公開基点を付けるのはビルド時。この段階では相対パスだけを受け付ける。
  const byPhoto = ImageMapSchema.parse(images);
  const counts = new Map<ProductId, number>();
  const photos = data.photos.map(({ id, products, unknownProducts, tags, caption, alt }) => {
    const pair = byPhoto[id];
    if (!pair) throw new Error(`写真 ${id} に対応する公開画像がありません`);

    const ids = [...new Set(products)];
    for (const product of ids) counts.set(product, (counts.get(product) ?? 0) + 1);
    return { id, images: pair, products: ids, unknownProducts, tags, caption, alt };
  });

  const products = data.products.map(({ id, name, category, shop, url }) => ({
    id, name, category, shop, ...(url === undefined ? {} : { url }), count: counts.get(id) ?? 0,
  }));
  return PublicIndexSchema.parse({ categories: data.categories, terms: data.terms, products, photos });
};

function searchText(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

export const select: Select = (index, filter) => {
  const query = searchText(filter.query.trim());
  const matchingIds = query
    ? new Set(index.products.filter(p => searchText(p.name).includes(query)).map(p => p.id))
    : null;

  return index.photos
    .filter(photo =>
      (!matchingIds || photo.products.some(id => matchingIds.has(id))) &&
      filter.products.every(id => photo.products.includes(id)) &&
      filter.tags.every(tag => photo.tags.includes(tag)))
    .map(photo => photo.id);
};

export const encodeFilter: EncodeFilter = ({ query, products, tags }) => {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  for (const id of products) params.append("product", id);
  for (const tag of tags) params.append("tag", tag);
  return params;
};

// 未知の ID や空の指定も保持し、共有された条件を勝手に緩めない。
export const decodeFilter: DecodeFilter = params => ({
  query: params.get("q") ?? "",
  products: params.getAll("product"),
  tags: params.getAll("tag"),
});
