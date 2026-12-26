import { data as sample, images as sampleImages } from "../../samples/examples.ts";
import type { Photo, Product } from "../../src/core/index.ts";
import { photoId } from "../../src/core/node.ts";

export function collection() {
  const data = structuredClone(sample);
  const images = structuredClone(sampleImages);
  const [cape, pin] = data.products;
  const ribbon: Product = { ...pin, id: "local-ribbon", name: "青いＲＩＢＢＯＮ" };
  const bell: Product = { ...pin, id: "local-bell", name: "鈴" };
  const unused: Product = { ...pin, id: "local-other-pin" };
  data.products.push(ribbon, bell, unused);

  function add(products: string[], tags: string[]): Photo {
    const number = data.photos.length + 1;
    const image = `private/${number}.png`;
    const id = photoId(image);
    const photo = { id, image, products, tags, unknownProducts: [], caption: "", alt: "" };
    data.photos.push(photo);
    images[id] = {
      list: { path: `images/${number}-small.webp`, width: 320, height: 180 },
      large: { path: `images/${number}.png`, width: 960, height: 540 },
    };
    return photo;
  }

  add([], ["和装"]).unknownProducts.push("未登録の帽子");
  while (data.photos.length < 24) add([], []);

  const pair = [cape.id, pin.id, ribbon.id];
  const tags = ["和装", "白 + 青&冬🌙"];
  add([...pair, pin.id], tags);
  add([...pair, bell.id], [...tags, "正月"]);
  return { data, images, cape, pin, ribbon, bell, unused, tags };
}
