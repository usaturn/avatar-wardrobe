import { ImageMapSchema, PublicIndexSchema, type MakeIndex, type ProductId } from "../core/index.ts";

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
