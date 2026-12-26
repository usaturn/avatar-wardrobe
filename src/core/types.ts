import type { Categories, ImportRow, PhotoRow, Product, ProductId, Terms } from "./input.ts";
import type { Config } from "./node.ts";
import type { Filter, ImageMap, PhotoId, PublicIndex } from "./public.ts";

export interface Diagnostic {
  severity: "warning" | "error";
  file: string;
  line?: number;
  reason: string;
}

export interface Photo {
  id: PhotoId;
  image: string;
  thumbnail?: string;
  products: ProductId[];
  unknownProducts: string[];
  tags: string[];
  caption: string;
  alt: string;
}

export interface Dataset {
  categories: Categories;
  terms: Terms;
  products: Product[];
  photos: Photo[];
}

export interface RowSource {
  file: string;
  line: number;
  // BOM を含む原文に対する UTF-16 の範囲。引用符も含み、end は含めない。
  columns: Record<string, { start: number; end: number }>;
}

export interface Snapshot {
  data: Dataset;
  files: Record<string, { text: string; version: string }>;
  rows: Record<PhotoId, RowSource>;
  warnings: Diagnostic[];
}

export type ProductEdit =
  | { kind: "addProduct"; product: Product }
  | { kind: "updateProduct"; id: ProductId; product: Product };

export type Edit =
  | ProductEdit
  | { kind: "addPhoto"; row: PhotoRow; bytes: Uint8Array }
  | { kind: "updatePhoto"; id: PhotoId; changes: Partial<Pick<PhotoRow,
      "products" | "tags" | "caption" | "thumbnail" | "alt">> };

export interface ImportOptions {
  existing: Product[];
  categories: Categories;
  refresh: ProductId[];
  fetch: (url: string, options: RequestInit) => Promise<Response>;
  wait: (milliseconds: number) => Promise<void>;
}

// changes は保存前の案。追加件数は saveEdits の成功後に呼び出し元が確定する。
export interface ImportReport {
  changes: ProductEdit[];
  skipped: ProductId[];
  failures: { url: string; reason: string }[];
}

export type SaveResult =
  | { ok: true; versions: Record<string, string> }
  | { ok: false; kind: "conflict" | "outside" | "invalid" | "io"; diagnostics: Diagnostic[] };

export interface AdminServer {
  url: string;
  close(): Promise<void>;
}

export interface BuildResult {
  outputRoot: string;
  photoCount: number;
  productCount: number;
}

export interface GalleryProps {
  indexUrl: string;
}

export type ReadSnapshot = (config: Config) => Promise<Snapshot>;
export type ReadImports = (path: string) => Promise<ImportRow[]>;
export type ImportBooth = (rows: ImportRow[], options: ImportOptions) => Promise<ImportReport>;
export type PrepareImages = (data: Dataset, config: Config) => Promise<ImageMap>;
export type MakeIndex = (data: Dataset, images: ImageMap) => PublicIndex;
export type Select = (index: PublicIndex, filter: Filter) => PhotoId[];
export type DecodeFilter = (params: URLSearchParams) => Filter;
export type EncodeFilter = (filter: Filter) => URLSearchParams;
export type MountGallery = (root: HTMLElement, index: PublicIndex) => void;
export type SaveEdits = (config: Config, before: Snapshot, edits: Edit[]) => Promise<SaveResult>;
export type StartAdmin = (config: Config, port: number) => Promise<AdminServer>;
export type BuildSite = (config: Config) => Promise<BuildResult>;
