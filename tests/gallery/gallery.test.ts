import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type Locator } from "playwright";
import { decodeFilter } from "../../src/search/index.ts";
import { bell, coat, index, other, pin, serve, tag, term, winter } from "./site.ts";

async function checkImage(image: Locator, width: number) {
  await image.evaluate((el: HTMLImageElement) => el.decode());
  assert.equal(await image.evaluate((el: HTMLImageElement) => el.naturalWidth), width);
}

const focused = (element: Locator) => element.evaluate(el => el === document.activeElement);

test("サブディレクトリで静的な写真一覧を閲覧できる", async t => {
  const url = await serve(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1280, 390]) {
    await t.test(width + "px で追加した写真も拡大し、販売先と用語を開ける", async t => {
      const touch = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: touch });
      t.after(() => page.close());
      page.setDefaultTimeout(5000);
      await page.context().route(coat.url, route => route.fulfill({ body: "shop" }));
      await page.goto(url);
      const cards = page.getByRole("article");
      const first = cards.first();
      await first.waitFor();
      assert.equal(await cards.count(), 24);
      const columns = await cards.evaluateAll(nodes =>
        nodes.filter(n => n.getBoundingClientRect().top === nodes[0].getBoundingClientRect().top).length);
      assert.ok(touch ? columns === 1 : columns > 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const text = await first.innerText();
      assert.ok(text.includes(index.photos[0].unknownProducts[0]));
      assert.ok(text.includes("冬 <海> & 🌙") && text.includes("[[未登録]] [[途中"));
      assert.equal(await first.locator("img").getAttribute("alt"), "");
      assert.ok(await first.getByRole("button", { name: /拡大/ }).isVisible());

      const explanation = first.getByText(index.terms[term], { exact: true });
      const word = first.getByRole("button", { name: term, exact: true });
      if (touch) await word.tap();
      else await word.click();
      assert.ok(await explanation.isVisible());
      await word.press("Enter");
      assert.ok(!await explanation.isVisible());
      await word.press("Space");
      assert.ok(await explanation.isVisible());
      const popup = page.waitForEvent("popup");
      await first.getByRole("link", { name: coat.name }).click();
      const shop = await popup;
      assert.equal(shop.url(), coat.url);
      await shop.close();
      assert.equal(page.url(), url);

      await cards.last().scrollIntoViewIfNeeded();
      await cards.nth(47).waitFor({ state: "attached" });
      assert.equal(await cards.count(), 48);
      const extra = cards.nth(24);
      assert.equal(await extra.getByRole("link", { name: pin.name }).count(), 0);
      assert.ok((await extra.innerText()).includes(pin.name));
      const image = extra.locator("img");
      await image.scrollIntoViewIfNeeded();
      const photo = index.photos[24];
      await checkImage(image, photo.images.list.width);
      const opener = extra.getByRole("button", { name: new RegExp(photo.alt) });
      const dialog = page.getByRole("dialog");
      for (const close of ["Escape", "button"]) {
        await opener.click();
        await checkImage(dialog.locator("img"), photo.images.large.width);
        assert.equal(await dialog.locator("img").getAttribute("alt"), photo.alt);
        if (close === "Escape") await page.keyboard.press("Escape");
        else await dialog.getByRole("button").click();
        await dialog.waitFor({ state: "hidden" });
        assert.ok(await focused(opener));
      }
      await cards.last().scrollIntoViewIfNeeded();
      await cards.nth(index.photos.length - 1).waitFor();
      assert.equal(await cards.count(), index.photos.length);
      t.diagnostic(columns + "列、24 → 48 → " + await cards.count() + "枚");
    });

    await t.test(width + "px で未表示分も探し、共有した条件から同じ写真に戻れる", async t => {
      const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width === 390 });
      t.after(() => page.close());
      page.setDefaultTimeout(5000);
      const start = url + "?from=album#look";
      await page.goto(start);
      const cards = page.getByRole("article");
      const count = page.getByRole("status");
      const search = page.getByRole("searchbox");
      const products = page.getByRole("combobox", { name: "商品", exact: true });
      const tags = page.getByRole("combobox", { name: "一般タグ" });
      const addProduct = page.getByRole("button", { name: "商品を追加" });
      const addTag = page.getByRole("button", { name: "一般タグを追加" });
      const clear = page.getByRole("button", { name: "すべて解除" });

      async function results(...positions: number[]) {
        const alts = await cards.locator("img").evaluateAll(nodes => nodes.map(el => el.getAttribute("alt")));
        assert.deepEqual(alts, positions.map(n => index.photos[n - 1].alt));
        assert.ok((await count.innerText()).includes(positions.length + "枚"));
      }

      async function atTop() {
        assert.ok(await focused(count));
        const box = await cards.first().boundingBox();
        assert.ok(box && box.y >= 0 && box.y < 800);
      }

      await cards.first().waitFor();
      assert.equal(await search.count(), 1);
      await cards.last().scrollIntoViewIfNeeded();
      await cards.nth(24).getByRole("button", { name: new RegExp(coat.count + "枚") }).click();
      await results(1, 25, 50);
      await atTop();
      await cards.nth(1).getByRole("button", { name: new RegExp(pin.count + "枚") }).click();
      await results(25, 50);
      await atTop();
      const chips = page.getByRole("group", { name: "選択中の条件" });
      const selectedPin = chips.getByRole("button", { name: new RegExp(pin.id) });
      assert.ok(await selectedPin.isVisible());
      assert.ok((await products.locator("optgroup").allTextContents()).some(group =>
        group.includes(other.id) && group.includes(pin.id)));
      assert.equal(await cards.last().getByRole("button", { name: /1枚/ }).count(), 0);
      await cards.first().getByRole("button", { name: tag }).click();
      await results(25);
      await atTop();
      assert.ok(await cards.first().getByRole("button", { name: /2枚/ }).isVisible());
      assert.ok(!await page.getByText(index.terms[term], { exact: true }).isVisible());
      await selectedPin.click();
      await results(1, 25);
      await atTop();

      await products.focus();
      await products.press("ArrowDown");
      await products.press("ArrowDown");
      assert.equal(await products.inputValue(), pin.id);
      await results(1, 25);
      await addProduct.click();
      assert.ok(await focused(products));
      await tags.focus();
      await tags.press("ArrowDown");
      await tags.press("ArrowDown");
      assert.equal(await tags.inputValue(), winter);
      assert.deepEqual(decodeFilter(new URL(page.url()).searchParams).tags, [tag]);
      await addTag.press("Enter");
      assert.ok(await focused(tags));
      await search.fill(coat.name);
      assert.ok(await focused(search));
      await results(25);
      const shared = new URL(page.url());
      assert.equal(shared.pathname, new URL(start).pathname);
      assert.equal(shared.searchParams.get("from"), "album");
      assert.equal(shared.hash, new URL(start).hash);
      assert.deepEqual(decodeFilter(shared.searchParams), {
        query: coat.name, products: [coat.id, pin.id], tags: [tag, winter],
      });
      await page.reload();
      await cards.first().waitFor();
      await results(25);
      assert.equal(await search.inputValue(), coat.name);
      assert.ok(await selectedPin.isVisible());
      await tags.selectOption(winter);
      await clear.click();
      assert.ok(await focused(clear));
      assert.ok(await addTag.isDisabled());
      assert.equal(await cards.count(), 24);
      assert.equal(page.url(), start);
      await search.fill(bell.name);
      await results(50);
      await products.selectOption(other.id);
      await addProduct.click();
      await results();
      assert.equal(await page.getByRole("alert").count(), 0);
      await search.fill("");
      await results(1);

      await page.goto(url + "?product=local-gone&tag=");
      await search.waitFor();
      await results();
      await chips.getByRole("button", { name: /local-gone/ }).click();
      await results();
      const empty = chips.getByRole("button");
      assert.ok((await empty.innerText()).includes("空"));
      await empty.click();
      assert.equal(await cards.count(), 24);
      assert.equal(page.url(), url);
    });
  }

  await t.test("空白の違いを含めて同じ表示になる商品でも販売先と絞り込み先を選び分けられる", async t => {
    const page = await browser.newPage();
    t.after(() => page.close());
    page.setDefaultTimeout(5000);
    const data = structuredClone(index);
    const second = { ...pin, name: coat.name, count: coat.count, url: "https://shop.invalid/pin" };
    const third = {
      ...second, id: other.id, name: " " + coat.name.replace(" ", "  "), url: "https://shop.invalid/other",
    };
    data.products[1] = second;
    data.products[2] = third;
    for (const photo of data.photos) {
      if (photo.products.includes(second.id)) photo.products.push(third.id);
    }
    data.photos[0].products.push(second.id);
    await page.route("**/photos.json", route => route.fulfill({ json: data }));
    await page.goto(url);
    const first = page.getByRole("article").first();
    await first.waitFor();
    for (const product of [coat, second, third]) {
      const link = first.getByRole("link", { name: new RegExp(product.id) });
      assert.equal(await link.getAttribute("href"), product.url);
      assert.ok((await link.innerText()).includes(coat.name));
      const option = page.getByRole("option", { name: new RegExp(product.id) });
      assert.equal(await option.getAttribute("value"), product.id);
    }
    for (const product of [second, third]) {
      await first.getByRole("button", { name: new RegExp(product.id) }).click();
      assert.deepEqual(decodeFilter(new URL(page.url()).searchParams).products, [product.id]);
      await page.getByRole("button", { name: new RegExp(product.id + ".*解除") }).click();
    }
  });

  await t.test("HTTP 失敗と不正な公開データでは読み込みエラーを通知する", async t => {
    const page = await browser.newPage();
    t.after(() => page.close());
    for (const status of [404, 200]) {
      await page.route("**/photos.json", route => route.fulfill({ status, json: {} }));
      await page.goto(url);
      await page.getByRole("alert").waitFor({ timeout: 5000 });
      assert.equal(await page.getByRole("article").count(), 0);
    }
  });
});
