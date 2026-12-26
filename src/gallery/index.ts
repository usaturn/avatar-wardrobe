import type { MountGallery } from "../core/index.ts";
import { select } from "../search/index.ts";
import { card, viewer } from "./card.ts";

const batchSize = 24;

export const mountGallery: MountGallery = (root, index) => {
  const products = new Map(index.products.map(p => [p.id, p]));
  const photos = new Map(index.photos.map(p => [p.id, p]));
  const { dialog, open } = viewer();
  const grid = document.createElement("div");
  grid.className = "wardrobe-grid";
  const end = document.createElement("div");
  root.classList.add("wardrobe");
  root.replaceChildren(grid, end, dialog);

  const ids = select(index, { query: "", products: [], tags: [] });
  let offset = 0;
  function appendBatch() {
    for (const id of ids.slice(offset, offset + batchSize)) {
      grid.append(card(photos.get(id)!, ++offset, products, index.terms, open));
    }
    if (offset === ids.length) observer.disconnect();
  }
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) appendBatch();
  }, { rootMargin: "240px 0px" });
  observer.observe(end);
  appendBatch();
};
