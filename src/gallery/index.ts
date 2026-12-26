import type { Filter, MountGallery, PublicIndex } from "../core/index.ts";
import { decodeFilter, encodeFilter, select } from "../search/index.ts";
import { button, card, viewer } from "./card.ts";

const batchSize = 24;

function picker(label: string, prompt: string, add: (value: string) => void) {
  const field = document.createElement("select");
  field.setAttribute("aria-label", label);
  const placeholder = new Option(prompt, "");
  placeholder.disabled = true;
  field.append(placeholder);
  const group = document.createElement("div");
  group.className = "wardrobe-picker";
  const confirm = button("追加", () => {
    add(field.value);
    reset();
    field.focus();
  });
  confirm.setAttribute("aria-label", label + "を追加");
  function reset() {
    field.selectedIndex = 0;
    confirm.disabled = true;
  }
  field.onchange = () => {
    confirm.disabled = field.selectedIndex <= 0;
  };
  group.append(field, confirm);
  reset();
  return { group, field, reset };
}

function productChoices(index: PublicIndex, field: HTMLSelectElement) {
  // 前後や連続する空白の違いは表示すると見分けられない。
  const displayKey = (name: string) => name.trim().replace(/\s+/gu, " ");
  const names = Map.groupBy(index.products, p => displayKey(p.name));
  const choices = new Map<string, PublicIndex["products"][number]>();
  for (const [key, products] of Map.groupBy(index.products, p => p.category)) {
    const group = document.createElement("optgroup");
    group.label = Object.hasOwn(index.categories, key) ? index.categories[key] : key;
    for (const product of products) {
      const { id, name } = product;
      const text = names.get(displayKey(name))!.length > 1 ? name + " (" + id + ")" : name;
      group.append(new Option(text, id));
      choices.set(id, { ...product, name: text });
    }
    field.append(group);
  }
  return choices;
}

function updateUrl(filter: Filter) {
  const url = new URL(location.href);
  for (const key of ["q", "product", "tag"]) url.searchParams.delete(key);
  for (const [key, value] of encodeFilter(filter)) url.searchParams.append(key, value);
  history.replaceState(history.state, "", url);
}

export const mountGallery: MountGallery = (root, index) => {
  const photos = new Map(index.photos.map(p => [p.id, p]));
  let filter = decodeFilter(new URLSearchParams(location.search));
  const { dialog, open } = viewer();

  const controls = document.createElement("div");
  controls.className = "wardrobe-controls";
  const query = document.createElement("input");
  query.type = "search";
  query.placeholder = "商品名で検索";
  query.setAttribute("aria-label", "商品名");
  query.value = filter.query;
  query.oninput = () => change({ ...filter, query: query.value });

  const product = picker("商品", "カテゴリーから商品を選択", id => add("products", id));
  const products = productChoices(index, product.field);
  const tags = picker("一般タグ", "一般タグを選択", tag => add("tags", tag));
  for (const tag of new Set(index.photos.flatMap(p => p.tags))) tags.field.append(new Option(tag, tag));
  const clear = button("すべて解除", () => {
    query.value = "";
    product.reset();
    tags.reset();
    change({ query: "", products: [], tags: [] });
  });
  controls.append(query, product.group, tags.group, clear);

  const chips = document.createElement("div");
  chips.className = "wardrobe-chips";
  chips.role = "group";
  chips.setAttribute("aria-label", "選択中の条件");
  const count = document.createElement("p");
  count.role = "status";
  count.tabIndex = -1;
  const grid = document.createElement("div");
  grid.className = "wardrobe-grid";
  const end = document.createElement("div");
  root.classList.add("wardrobe");
  root.replaceChildren(controls, chips, count, grid, end, dialog);

  function add(key: "products" | "tags", value: string, fromCard = false) {
    change({ ...filter, [key]: [...new Set([...filter[key], value])] }, fromCard);
  }

  function change(next: Filter, showResults = false) {
    filter = next;
    updateUrl(filter);
    render();
    if (showResults) {
      count.focus({ preventScroll: true });
      count.scrollIntoView({ block: "start" });
    }
  }

  const actions = {
    open,
    addProduct: (id: string) => add("products", id, true),
    addTag: (tag: string) => add("tags", tag, true),
  };
  let observer: IntersectionObserver | undefined;
  function render() {
    chips.replaceChildren();
    for (const key of ["products", "tags"] as const) {
      for (const value of new Set(filter[key])) {
        const name = key === "products" ? products.get(value)?.name ?? value : value;
        const label = (key === "products" ? "商品 " : "タグ ") + (name.trim() ? name : "空の条件");
        const chip = button(label + " ×", () => {
          change({ ...filter, [key]: filter[key].filter(v => v !== value) }, true);
        });
        chip.setAttribute("aria-label", label + "を解除");
        chips.append(chip);
      }
    }

    const ids = select(index, filter);
    count.textContent = ids.length ? ids.length + "枚の写真" : "該当する写真はありません（0枚）";
    observer?.disconnect();
    grid.replaceChildren();
    let offset = 0;
    function appendBatch() {
      for (const id of ids.slice(offset, offset + batchSize)) {
        grid.append(card(photos.get(id)!, ++offset, products, index.terms, actions));
      }
      if (offset < ids.length) observer!.observe(end);
    }
    observer = new IntersectionObserver((entries, current) => {
      // 条件変更前にキューに入った通知は、古い検索結果を指している。
      if (current !== observer || !entries.some(entry => entry.isIntersecting)) return;
      current.disconnect();
      appendBatch();
    }, { rootMargin: "240px 0px" });
    appendBatch();
  }
  render();
};
