import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, type Locator } from "playwright";
import { coat, index, pin, serve, term } from "./site.ts";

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
  }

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
