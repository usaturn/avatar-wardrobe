# 商品と写真の登録データ

まず Dev Container の Node.js 24 と npm で、リポジトリのルートから次を実行します。

```sh
./scripts/verify.sh </dev/null
```

依存が無くても、ロックファイルからインストールして型検査とテストを実行できます。
初回は npm と Playwright のダウンロードに通信が必要です。BOOTH のページには接続しません。
サンプルは架空の商品と自作の色見本です。[入力例](../samples/data/) と
[処理間で渡す値の例](../samples/examples.ts) を比較できます。後者は型を確認するための例で、
画像の公開用パスは実際のビルドで生成する値を想定しています。

## 個人用のコピーを作る

初回は空の場所にコピーしてください。既にある private を上書きしない手順です。

```sh
mkdir private && cp -R samples/config.json samples/data samples/photos private/
node --import tsx --input-type=module -e 'import {loadConfig} from "./src/core/node.ts"; console.log(await loadConfig("private/config.json"))'
```

設定ファイルは UTF-8 の JSON です。`{}` で次と同じ配置になります。

```json
{
  "dataRoot": "data",
  "photoRoot": "photos",
  "outputRoot": "dist",
  "cacheRoot": ".cache",
  "base": "/",
  "listMax": 480,
  "largeMax": 1600
}
```

- 登録ファイルは `dataRoot`、元画像と用意済みのサムネイルは `photoRoot` に置きます。
  例えば `{"dataRoot":"登録データ","photoRoot":"/mnt/pictures","base":"/wardrobe/"}` なら、
  設定ファイルの隣の「登録データ」と絶対パスの写真フォルダーを使います。
- 公開先には `outputRoot` だけを使います。`cacheRoot` は再利用用の非公開領域です。
  4つの場所は互いに独立したディレクトリを指定してください。既存部分のリンクを解決した結果が
  同じ場所や親子になる場合、設定ファイルが出力やキャッシュに入る場合は書き込む前に失敗します。
  設定の読み込みだけではディレクトリは作成されません。
- `base` はサイト内の公開基点です。前後に / を付け、各階層には半角英数字、ハイフン、
  アンダースコア、先頭以外のピリオドを使います。長辺は一覧と拡大の順にピクセル単位の正整数で、
  一覧は拡大以下にします。
- ルート直下の private、config.json、data、photos と、dist、.cache は Git の対象外です。
  設定で別の場所に変える場合はリポジトリの外か private 配下を使います。
  **samples は公開されます。** 個人の写真や辞書は入れないでください。

## 商品を1件ずつ登録する

以下の相対パスは登録データのルートを基準にしています。
例えば `products/local-pin.json` は次のとおりです。

```json
{
  "id": "local-pin",
  "name": "星ピン",
  "originalName": "星ピン",
  "category": "accessory",
  "shop": "",
  "aliases": []
}
```

登録後は ID を変えず、ファイル名を `<id>.json` にします。
自作や外部商品は `local-` に半角英数字で始まる名前を続けます。2文字目以降はハイフンと
アンダースコアも使えます。元のタイトルを originalName に残し、表示名 name の変更時は
旧名を別名 aliases に追加します。ショップ名がなければ空文字にできます。
販売先 url は省略できます。指定できるのは http または https の絶対 URL です。

[BOOTH 商品の例](../samples/data/products/booth-900000000001.json) では、
`booth-` に先頭ゼロのない正の10進商品番号を続けます。販売先がある場合は同じ番号が必要です。
`https://booth.pm/ja/items/123`、英語版の `/en/items/123`、
`https://shop.booth.pm/items/123` はいずれも `booth-123` です。
取得できなかった商品も、同じ ID で手入力できます。

[取り込み一覧](../samples/data/imports.tsv) は UTF-8 の TSV で、url が必須、category と name が任意です。
表示名の省略時は元タイトル、分類の省略時は accessory を使います。該当キーがない場合は指定してください。
取得時は HTTPS の BOOTH とそのサブドメインに限ります。リンクの形式が不正な行も読み取って
個別に失敗を報告します。取り込みは変更案を返し、追加件数は保存成功後に確定します。

## 分類と用語を追加する

[categories.json](../samples/data/categories.json) の初期分類は avatar（アバター）、outfit（衣装）、
hair（髪型）、accessory（小物）です。例えば `"shoes": "靴"` を加え、商品の category に
`shoes` を指定できます。キーは半角英字で始め、半角英数字、ハイフン、アンダースコアを使います。
表示名だけを変える場合はキーを残します。キーを変更するときは商品と取り込み一覧も合わせて変更します。

[terms.json](../samples/data/terms.json) は用語から説明への辞書です。
`"夜光糸": "暗い所で淡く光る架空の糸。"` を登録すると、一言の `[[夜光糸]]` が説明への参照になります。
空の指定や閉じ忘れはそのままの文字列です。タグは用語参照として扱いません。

## 写真を表に書く

`photos/` に [年月別 CSV](../samples/data/photos/2026-12.csv) または
[TSV](../samples/data/photos/2026-11-managed.tsv) を置きます。UTF-8 で BOM は任意、改行は LF と CRLF に対応する形式です。
区切りや改行を含む値を二重引用符で囲み、値中の二重引用符は2つ重ねます。

| 列 | 書き方 |
| --- | --- |
| image（必須） | 写真ルートからの相対パス。例は `夕 空.png`。JPEG・PNG・WebP のいずれか |
| products | `月衣\|local-pin` のように表示名・別名・ID を半角の縦棒で区切る |
| tags | `夜\|冬` のように一般タグを同じ区切りで書く |
| caption | 一言。例は `[[夜光糸]]で, 光る🌙` |
| thumbnail | 一覧用に別画像を使う場合の写真ルート相対パス。空なら image が一覧の元画像 |
| alt | 画像の代替テキスト |

画像の区切りは / です。絶対パス、空の階層、. や .. は使えません。
ファイル名の降順、同じファイル内では記載順に並べます。管理画面からの新規追加先は
登録データの `photos/YYYY-MM-managed.tsv`（保存時の現地年月）です。編集は元の行を更新します。

## 後続機能が使う境界

[ブラウザ用の入口](../src/core/index.ts) からスキーマと[型](../src/core/types.ts)を、
[Node 専用の入口](../src/core/node.ts) から設定読み込み、写真 ID、追記ファイル名を使います。
ここで検証するのは設定、個々の入力と公開形式です。以下の処理は各担当が実装します。

- 読み込みでは縦棒で分けた値の前後空白と空要素を除きます。ID 完全一致を優先し、
  表示名と別名を合わせて複数商品に一致すればエラーにします。同一商品やタグは最初の1件を残します。
  未登録の商品と用語は警告し、文字を残します。商品 ID の重複、ファイル名や分類の不整合、
  画像の欠落、同じ画像を2行に書いた場合はエラーです。診断は重大度、ファイル、該当時は1始まりの行、理由を持ちます。
- Dataset は解決後の写真と商品、分類、用語を持ちます。Snapshot には登録ファイルの元バイト列の
  SHA-256 を版として記録し、原文と写真行の出典も残します。列の範囲は BOM と引用符を含む原文の
  UTF-16 単位で、開始位置を含み終了位置を含みません。保存時は版を比較し、無関係な列や行は保ちます。
- 写真 ID は写真ルート相対パスの UTF-8 から作る SHA-256 の十六進表記です。改名で変わり、
  ファイル名の推測を防ぐものではありません。ImageMap は一覧と拡大の公開相対パス
  （例 `images/a.png`）と寸法を持ちます。PublicIndex には閲覧に使う項目だけを渡し、
  ビルドが JSON の書き出し時に基点を一度付けます。閲覧側はそのパスをそのまま使います。
- 絞り込みの Filter は商品名の検索語、商品 ID の配列、一般タグの配列を持ちます。
  管理サーバーの起動結果は待受 URL と、終了時に await する close() を持ちます。
- `npm run check` は TypeScript、`npm test` は `tests/**/*.test.ts` を検査します。
  検証スクリプトは Astro ファイルが加わると astro check も実行します。
  実際の静的ビルド検査は結合時に `tests/integration/` へ追加します。
