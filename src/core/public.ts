import { z } from "zod";
import { CategoriesSchema, ProductSchema, TermsSchema } from "./input.ts";

export const PhotoIdSchema = z.string().regex(/^[0-9a-f]{64}$/);
export type PhotoId = z.infer<typeof PhotoIdSchema>;

const relativeImage = z.string().regex(/^images\/(?:[\w-]+\/)*[\w-]+\.(?:jpe?g|png|webp)$/i);
const publicImage = z.string().regex(/^(?:\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*)?images\/(?:[\w-]+\/)*[\w-]+\.(?:jpe?g|png|webp)$/i);

function imagePair(path: z.ZodString) {
  const image = z.strictObject({ path, width: z.int().positive(), height: z.int().positive() });
  return z.strictObject({ list: image, large: image });
}

export const ImageMapSchema = z.record(PhotoIdSchema, imagePair(relativeImage));
export type ImageMap = z.infer<typeof ImageMapSchema>;

const PublicProductSchema = z.strictObject({
  id: ProductSchema.shape.id,
  name: ProductSchema.shape.name,
  category: ProductSchema.shape.category,
  shop: ProductSchema.shape.shop,
  url: ProductSchema.shape.url,
  count: z.int().nonnegative(),
});

export const PublicIndexSchema = z.strictObject({
  categories: CategoriesSchema,
  terms: TermsSchema,
  products: z.array(PublicProductSchema),
  photos: z.array(z.strictObject({
    id: PhotoIdSchema,
    images: imagePair(publicImage),
    products: z.array(ProductSchema.shape.id),
    unknownProducts: z.array(z.string()),
    tags: z.array(z.string()),
    caption: z.string(),
    alt: z.string(),
  })),
});
export type PublicIndex = z.infer<typeof PublicIndexSchema>;

export const FilterSchema = z.strictObject({
  query: z.string(),
  products: z.array(z.string()),
  tags: z.array(z.string()),
});
export type Filter = z.infer<typeof FilterSchema>;
