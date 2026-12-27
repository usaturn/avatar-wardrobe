# Avatar Wardrobe

写真に写った衣装や小物を商品名で探せる静的ギャラリーです。手元で登録データを編集し、ビルドしたサイトだけを HTTP で配信します。

- **[初めての方へ](docs/guide.md)**: ソースから配布パッケージ（`.tgz`）を作って手元に導入し、自作の画像 1 枚と衣装の登録から静的ギャラリーでの検索・拡大・更新までを順に進める利用者向けガイドです（npm への正式公開を確認する前はこちらを使ってください）。
- **npm 公開確認後に導入する場合**: 下の「npm で使う」にあるパッケージ名指定（`@usaturn/avatar-wardrobe`）の手順を使ってください。
- **リポジトリのサンプルで試す・開発する場合**: 下の「サンプルで始める」を使ってください。

> npm パッケージなどの配布物からこの README を開いている場合、`docs/guide.md` は同梱されていないため相対リンクは開けません。[GitHub リポジトリ](https://github.com/usaturn/avatar-wardrobe)の同じ版から `docs/guide.md` を開いてください。

## npm で使う

Node.js 24 と npm を使います。以下は npm への公開後の手順です。
インストールするパッケージは `@usaturn/avatar-wardrobe`、起動するコマンドは `avatar-wardrobe` です。
自分の写真用に空のディレクトリを作り、その中で実行してください。

```sh
npm init -y
npm install @usaturn/avatar-wardrobe
npx --no-install playwright install chromium
npx avatar-wardrobe init
npx avatar-wardrobe admin --port 0
```

Chromium は一部の PNG の色を保って縮小するために使います。
管理画面は手元の `127.0.0.1` だけで開きます。表示された URL をブラウザで開き、
「商品」で使った衣装などを登録します。「写真」で画像と商品を選び、保存してください。
終了は Ctrl+C です。`--port 0` で空きポートを選び、省略すると 4322 を使います。

設定は `private/config.json` です。別の場所を使う場合は初期化から毎回
`npx avatar-wardrobe init --config "自分の写真/config.json"` のように指定します。
相対パスは設定ファイルのあるディレクトリを基準に解決します。
初期設定では `data/` に辞書と写真表、`photos/` に原本を保存します。
`init` は不足分だけを作ります。写真や設定を含む `private/` は Git の管理から外し、別途バックアップしてください。
再インストールで消える `node_modules/` 内は指定できません。

BOOTH の商品をまとめて登録する場合は、`private/data/imports.tsv` の見出しの下に
商品ページの HTTPS URL を 1 行ずつ書きます。タブ区切りの 2 列目に分類、3 列目に表示名を指定できます。
通常は登録済みの商品をスキップします。元のタイトルなどを再取得するときだけ `--refresh` を付けます。
失敗した URL と原因は標準エラーに出ます。成功分は保存され、一部でも失敗すると終了コードは非 0 になります。

```sh
npx avatar-wardrobe import
npx avatar-wardrobe import --refresh
```

登録後に `npx avatar-wardrobe build` で静的サイトを作ります。ビルドに BOOTH への接続は不要です。
HTTP で公開するのは、表示された出力先（既定では `private/dist/`）の中身だけです。
サブパスで配信する場合は、設定に `{"base":"/album/test/"}` のように指定して再ビルドします。

本体の更新時は同じ作業ディレクトリで次を実行します。写真や辞書は引き続き使えます。

```sh
npm install @usaturn/avatar-wardrobe@latest
npx --no-install playwright install chromium
npx avatar-wardrobe build
```

## サンプルで始める

[agent-workspace](https://github.com/usaturn/agent-workspace) の Dev Container で Node.js 24 と npm を使います。
リポジトリのルートで実行してください。最初の検証で依存と Chromium をインストールし、型検査、テスト、サンプルのビルドを行います。

```sh
./scripts/verify.sh </dev/null
mkdir private && cp -R samples/config.json samples/data samples/photos private/
npx --no-install tsx scripts/import.ts
npx --no-install tsx scripts/build.ts
```

コピーは初回だけです。既に `private/` がある場合は空の別の場所を用意してください。
サンプルの URL は架空で登録済みのため、通常の取り込みではスキップされます。サンプルには明示更新を使わないでください。
初回のインストール後、サンプルの再現に BOOTH への接続は不要です。

各コマンドは既定で `private/config.json` を読みます。別の設定を使う場合は、スクリプト名の直後にパスを指定します。
たとえば `npx --no-install tsx scripts/build.ts "作業用/config.json"` です。
設定が `{}` なら、設定ファイルの隣の `data/` が登録先、`photos/` が原本、`.cache/` が画像キャッシュ、`dist/` が公開専用の出力先です。
場所を変えるには次のように指定します。各ディレクトリが重ならないようにしてください。

```json
{
  "dataRoot": "data",
  "photoRoot": "photos",
  "cacheRoot": ".cache",
  "outputRoot": "dist",
  "base": "/"
}
```

## 登録する

### ファイルを編集する

1. `private/data/products/` に商品ごとの `<id>.json` を置きます。自作なら `local-pin` のような ID を使えます。
2. `private/photos/` に JPEG、PNG、WebP を置き、`private/data/photos/` の CSV または TSV に1枚1行で登録します。`image` は写真ルートからの相対パスで、`products` と `tags` は `|` 区切りです。
3. サンプルでは `private/data/photos/2026-12.csv` の「夕 空.png」の一言（`caption`）を変更して保存します。列の区切りや引用符は保ってください。

分類、別名、用語、サムネイル、入力例は[商品と写真の登録データ](docs/data.md)を参照してください。個人のデータは Git の対象外に置きます。

### BOOTH から取得する場合

`private/data/imports.tsv` は UTF-8 のタブ区切りで、見出しは `url` が必須、`category` と `name` は任意です。
実際に取得する場合はサンプルの行を自分の一覧に置き換え、HTTPS の商品ページを指定します。

```sh
npx --no-install tsx scripts/import.ts
```

未登録の商品を順に取得します。既存の商品も更新するときだけ末尾に `--refresh` を付けます。
一覧にある商品の元のタイトル、ショップ、販売 URL を再取得し、表示名・別名・分類は保持します。
追加、更新、スキップ、取得失敗の件数を表示します。取得できなかった行は URL と理由を表示し、成功分を保存して終了コードを非0にします。
保存が競合した場合は保存件数が0になります。編集内容を確認してから再実行してください。

取得できない商品は [BOOTH 商品の例](samples/data/products/booth-900000000001.json) を参考に、
商品番号に対応する `booth-<番号>` を ID として同名の JSON を手入力できます。
次の通常取り込みでは登録済みとして扱います。

### 管理画面から編集する

```sh
npx --no-install tsx scripts/admin.ts private/config.json 0
```

表示されたループバック URL を開き、写真の一覧から「夕 空.png」を選びます。
ファイルで編集した一言を確認し、商品やタグ、一言を更新して保存します。
保存先はファイル編集と同じです。確認後は Ctrl+C で管理サーバーを終了できます。

## 再ビルドと配信の確認

登録内容を変更したら、次を実行します。ビルドは手元の辞書と画像を使います。

```sh
npx --no-install tsx scripts/build.ts
uv run --no-project --python '>=3.14' python -m http.server 8080 --bind 127.0.0.1 --directory private/dist
```

[ルートのギャラリー](http://127.0.0.1:8080/) で「星ピン」を検索し、写真を押して拡大します。配信は Ctrl+C で停止します。
新しいビルドが完成すると出力先全体が入れ替わります。出力先は空か未作成の場所を使い、生成後は直接編集しないでください。
変更や別のファイルを検出した場合は、内容を退避するか別の空の出力先を指定します。入力や画像のエラーは修正して再ビルドします。

サブディレクトリで確認する場合は設定を `{"base":"/album/test/"}` にし、次を実行します。
新しい空の Web ルートを用意し、公開基点に合わせて完成したサイトだけをコピーします。

```sh
npx --no-install tsx scripts/build.ts
web_root=$(mktemp -d) &&
  mkdir -p "$web_root/album/test" &&
  cp -R private/dist/. "$web_root/album/test/" &&
  uv run --no-project --python '>=3.14' python -m http.server 8080 --bind 127.0.0.1 --directory "$web_root"
```

[サブディレクトリのギャラリー](http://127.0.0.1:8080/album/test/) で同じ操作を試せます。
配信対象は出力先の HTML、CSS、JavaScript、検索用 JSON、公開画像だけです。設定や原本を含む `private/` 全体は配信しないでください。
