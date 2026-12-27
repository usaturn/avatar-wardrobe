const $ = id => document.getElementById(id);
const editor = $("editor");
const target = $("target");
const notice = $("notice");
let state;
let photos = true;
let selected = "";
let dirty = false;
let busy = false;
let image;
let original;

function message(text, error = false) {
  notice.textContent = text;
  notice.classList.toggle("error", error);
}

function diagnostic({ file, line, reason }) {
  return file + (line ? " " + line + "行目" : "") + "　" + reason;
}

function lock(value) {
  busy = value;
  editor.disabled = busy || !state;
  $("reload").disabled = busy;
  for (const button of document.querySelectorAll("nav button")) button.disabled = editor.disabled;
}

function preview(file) {
  const img = $("preview");
  if (img.src) URL.revokeObjectURL(img.src);
  img.removeAttribute("src");
  img.hidden = !file;
  image = file;
  $("filename").textContent = file?.name ?? "";
  if (file) img.src = URL.createObjectURL(file);
}

function updateChoices() {
  const query = $("filter").value.toLowerCase().trim();
  const items = $("choices").querySelectorAll("label");
  let count = 0;
  for (const label of items) {
    label.hidden = !label.dataset.search.includes(query);
    if (label.querySelector("input").checked) count++;
  }
  $("count").textContent = count + " 件選択中";
}

function showPhoto(photo) {
  $("drop").hidden = !!photo;
  $("file").disabled = !!photo;
  if (photo) $("filename").textContent = photo.image;
  const unknown = photo?.unknownProducts ?? [];
  $("unknown").hidden = !unknown.length;
  $("unknown").textContent = "未登録の商品もそのまま保存します　" + unknown.join("、");
  const ids = photo?.products ?? [];
  $("choices").replaceChildren(...state.products.map(p => {
    const label = document.createElement("label");
    label.className = "item";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = p.id;
    box.checked = ids.includes(p.id);
    const text = document.createElement("span");
    const name = document.createElement("b");
    name.textContent = p.name;
    text.append(name, state.categories[p.category] + " · " + p.id);
    label.append(box, text);
    label.dataset.search = [p.name, ...p.aliases, p.id, state.categories[p.category]].join(" ").toLowerCase();
    return label;
  }));
  if (!state.products.length) $("choices").textContent = "「商品」で登録すると、ここから選べます。";
  updateChoices();
  $("tags").value = photo?.tags.join(" | ") ?? "";
  $("caption").value = photo?.caption ?? "";
  // ブラウザが改行を正規化するため、表示した後の値を比較に使う。
  original = { ids, tags: $("tags").value, caption: $("caption").value };
}

function showProduct(product, batch) {
  $("manual").hidden = $("alias-field").hidden = batch;
  $("batch").hidden = !batch;
  $("category").replaceChildren(...Object.entries(state.categories).map(([key, name]) => new Option(name, key)));
  $("sale").hidden = batch || !!product;
  $("source").hidden = !product;
  $("refresh").hidden = !product?.id.startsWith("booth-");
  $("import").hidden = batch || !!product;
  if (product) {
    $("name").value = product.name;
    $("aliases").value = product.aliases.join("\n");
    $("category").value = product.category;
    $("details").textContent = [product.originalName, product.shop, product.url, product.id].filter(Boolean).join("\n");
    original = { product, name: $("name").value, aliases: $("aliases").value };
  }
}

function display(id = "") {
  document.querySelector("form").reset();
  preview();
  selected = id;
  dirty = false;
  const batch = !photos && id === "import";
  const items = photos ? state.photos : state.products;
  const item = items.find(p => p.id === id);
  const subject = photos ? "写真" : "商品";
  const options = [new Option(photos ? "＋ 新しい写真" : "＋ 商品を手入力", "")];
  if (!photos) options.push(new Option("BOOTH から取り込む", "import"));
  target.replaceChildren(...options, ...items.map(p => new Option(photos ? p.image : p.name + " · " + p.id, p.id)));
  target.value = id;
  document.querySelector("h1").textContent = batch ? "BOOTH から取り込む" : subject + (item ? "を編集" : "を追加");
  $("submit").textContent = batch ? "取り込む" : subject + "を保存";
  $("photos-tab").setAttribute("aria-pressed", String(photos));
  $("products-tab").setAttribute("aria-pressed", String(!photos));
  $("photo").hidden = !photos;
  $("product").hidden = photos;
  $("import").hidden = photos;
  if (photos) showPhoto(item);
  else showProduct(item, batch);
  // 表示していないフォームの必須入力は検査しない。
  $("name").required = !photos && !batch;
  $("urls").required = batch;
  $("category").required = !photos;
}

function discard() {
  return !dirty || confirm("保存していない入力を破棄しますか？");
}

function navigate(toPhotos, id) {
  if (!discard()) {
    target.value = selected;
    return;
  }
  photos = toPhotos;
  display(id);
  message("");
}

function failure(response, result) {
  const reasons = (result.diagnostics ?? []).map(diagnostic);
  if (response.status === 409) {
    reasons.push("入力を控えて再読み込みしてください。同名の写真はファイル名を変更してください。");
  } else if (response.status >= 500 || response.status === 422) {
    reasons.push("ファイルを確認し、再読み込みしてください。");
  } else {
    reasons.push("入力と保存先を確認してください。");
  }
  return [result.message, ...reasons].filter(Boolean).join("\n");
}

async function load(saved = "", failedUrls = []) {
  lock(true);
  try {
    const response = await fetch("/api/state");
    const result = await response.json();
    if (!response.ok) throw new Error(failure(response, result));
    state = result;
    $("warnings").hidden = !state.warnings.length;
    $("warnings").querySelector("summary").textContent = "登録内容の確認事項 " + state.warnings.length + "件";
    $("warnings").querySelector("ul").replaceChildren(...state.warnings.map(warning => {
      const li = document.createElement("li");
      li.textContent = diagnostic(warning);
      return li;
    }));
    const items = photos ? state.photos : state.products;
    display(selected === "import" || items.some(p => p.id === selected) ? selected : "");
    if (failedUrls.length && selected === "import") {
      $("urls").value = failedUrls.join("\n");
      dirty = true;
    }
    message(saved, failedUrls.length > 0);
  } catch (error) {
    message(saved + "\n読み込めませんでした。再読み込みしてください。\n" + error.message, true);
  } finally {
    lock(false);
  }
}

function lines(value) {
  return value.split("\n").map(line => line.trim()).filter(Boolean);
}

function photoOperation() {
  const products = [...$("choices").querySelectorAll(":checked")].map(box => box.value);
  const tags = $("tags").value;
  const caption = $("caption").value;
  if (!selected) return { kind: "addPhoto", image: image.name, products, tags, caption };
  const changes = {};
  if (tags !== original.tags) changes.tags = tags;
  if (caption !== original.caption) changes.caption = caption;
  if (products.length !== original.ids.length || products.some(id => !original.ids.includes(id))) changes.products = products;
  return { kind: "updatePhoto", id: selected, changes };
}

function productOperation() {
  const category = $("category").value;
  if (selected === "import") return { kind: "import", category, urls: lines($("urls").value) };
  const name = selected && $("name").value === original.name ? original.product.name : $("name").value;
  const value = $("aliases").value;
  const aliases = selected && value === original.aliases ? original.product.aliases : lines(value);
  if (selected) return { kind: "updateProduct", id: selected, name, category, aliases };
  return {
    kind: "addProduct", name, category, aliases, shop: $("shop").value,
    url: $("url").value.trim() || undefined, number: $("number").value.trim() || undefined,
  };
}

function summary({ added, updated, skipped, failures }) {
  return [
    "追加 " + added + " 件　更新 " + updated + " 件　登録済み " + skipped + " 件　失敗 " + failures.length + " 件",
    ...failures.map(f => f.url + "　" + f.reason),
  ].join("\n");
}

async function submit(operation) {
  if (busy) return;
  lock(true);
  const category = $("category").value;
  const body = new FormData();
  body.set("data", JSON.stringify({ ...operation, version: state.version }));
  if (operation.kind === "addPhoto") body.set("file", image);
  message("処理中…");
  notice.scrollIntoView({ block: "nearest" });
  try {
    const response = await fetch("/api/save", { method: "POST", headers: { "X-Wardrobe": "save" }, body });
    const result = await response.json();
    const text = result.report ? summary(result.report) : "";
    if (!result.ok) {
      message([text, failure(response, result)].filter(Boolean).join("\n"), true);
      return;
    }
    await load(text || "保存しました。", result.report?.failures.map(f => f.url));
    if (selected === "import") $("category").value = category;
  } catch {
    message("保存結果を確認できません。入力を控え、再送する前に再読み込みしてください。", true);
  } finally {
    lock(false);
  }
}

$("photos-tab").onclick = () => { if (!photos) navigate(true, ""); };
$("products-tab").onclick = () => { if (photos) navigate(false, ""); };
$("import").onclick = () => navigate(false, "import");
target.onchange = () => navigate(photos, target.value);
$("reload").onclick = () => {
  if (discard()) load();
};
$("refresh").onclick = () => {
  if (discard()) submit({ kind: "refresh", id: selected });
};
$("filter").oninput = updateChoices;
$("filter").onkeydown = event => { if (event.key === "Enter") event.preventDefault(); };
$("choices").onchange = updateChoices;
editor.oninput = event => {
  if (event.target !== target && event.target !== $("filter")) dirty = true;
};
$("file").onchange = () => preview($("file").files[0]);
document.ondragover = event => event.preventDefault();
document.ondrop = event => event.preventDefault();
$("drop").ondragover = () => $("drop").classList.add("active");
$("drop").ondragleave = () => $("drop").classList.remove("active");
$("drop").ondrop = event => {
  $("drop").classList.remove("active");
  if (editor.disabled || !photos || selected) return;
  const files = event.dataTransfer.files;
  if (files.length !== 1) return message("写真は1枚ずつ選んでください。", true);
  dirty = true;
  preview(files[0]);
};
document.querySelector("form").onsubmit = async event => {
  event.preventDefault();
  if (photos && !selected) {
    if (!image) return message("写真を選んでください。", true);
    if (!/\.(jpe?g|png|webp)$/i.test(image.name) || !$("preview").naturalWidth) {
      return message("写真を表示できません。JPEG・PNG・WebP の画像を確認してください。", true);
    }
  }
  await submit(photos ? photoOperation() : productOperation());
};
window.onbeforeunload = event => { if (dirty || busy) event.preventDefault(); };
load();
