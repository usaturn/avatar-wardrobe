import { splitCaption, type PublicIndex } from "../core/index.ts";

type Photo = PublicIndex["photos"][number];
type Product = PublicIndex["products"][number];

export function button(text: string, action: () => void) {
  const control = document.createElement("button");
  control.type = "button";
  control.textContent = text;
  control.addEventListener("click", action);
  return control;
}

function picture({ path, width, height }: Photo["images"]["list"], alt: string, loading: "lazy" | "eager" = "eager") {
  const image = new Image(width, height);
  image.alt = alt;
  image.loading = loading;
  image.src = path;
  return image;
}

export function viewer() {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("aria-label", "拡大写真");
  const close = button("閉じる", () => dialog.close());
  dialog.append(close);
  return {
    dialog,
    open(photo: Photo) {
      dialog.replaceChildren(close, picture(photo.images.large, photo.alt));
      dialog.showModal();
    },
  };
}

function caption(text: string, terms: PublicIndex["terms"]) {
  const line = document.createElement("p");
  for (const part of splitCaption(text)) {
    if (typeof part === "string") {
      line.append(part);
    } else if (!Object.hasOwn(terms, part.term)) {
      line.append("[[" + part.term + "]]");
    } else {
      const explanation = document.createElement("span");
      explanation.hidden = true;
      explanation.textContent = terms[part.term];
      const word = button(part.term, () => {
        explanation.hidden = !explanation.hidden;
        word.ariaExpanded = String(!explanation.hidden);
      });
      word.ariaExpanded = "false";
      line.append(word, explanation);
    }
  }
  return line;
}

interface CardActions {
  open: (photo: Photo) => void;
  addProduct: (id: string) => void;
  addTag: (tag: string) => void;
}

function productLabel(product: Product, actions: CardActions) {
  const label = document.createElement("span");
  label.className = "wardrobe-product";
  if (product.url) {
    const link = document.createElement("a");
    link.textContent = product.name;
    link.href = product.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    label.append(link);
  } else {
    label.textContent = product.name;
  }
  if (product.count >= 2) {
    const count = button(product.count + "枚", () => actions.addProduct(product.id));
    count.setAttribute("aria-label", product.name + "の写真 " + product.count + "枚で絞り込む");
    label.append(count);
  }
  return label;
}

export function card(
  photo: Photo, position: number, products: Map<string, Product>,
  terms: PublicIndex["terms"], actions: CardActions,
) {
  const article = document.createElement("article");
  const zoom = button("", () => actions.open(photo));
  zoom.className = "wardrobe-zoom";
  zoom.setAttribute("aria-label", "写真を拡大 " + (photo.alt.trim() || position));
  const image = picture(photo.images.list, photo.alt, "lazy");
  zoom.append(image);
  article.append(zoom);

  const labels = document.createElement("div");
  for (const id of photo.products) {
    const product = products.get(id);
    if (product) labels.append(productLabel(product, actions));
  }
  for (const name of photo.unknownProducts) {
    const unknown = document.createElement("span");
    unknown.textContent = name;
    labels.append(unknown);
  }
  for (const tag of photo.tags) {
    labels.append(button("#" + tag, () => actions.addTag(tag)));
  }
  if (labels.childElementCount) article.append(labels);
  if (photo.caption) article.append(caption(photo.caption, terms));
  return article;
}
