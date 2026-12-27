# npm パッケージの公開手順

## 公開先と権限を確かめる

公開名の候補は `@usaturn/avatar-wardrobe`、初版は `0.1.0`、コマンド名は `avatar-wardrobe` です。
GitHub の所有者と npm のスコープの管理者は別々に確認します。名前の予約や公開権限の取得はこの手順に含みません。

```sh
npm config get registry
npm config get @usaturn:registry
npm whoami
npm view @usaturn/avatar-wardrobe versions --json
```

既定とスコープ別の設定から、実際の公開先が意図した npm レジストリであることを確認します。
初回は npm のユーザーまたは組織の管理画面で、スコープの所有者、パッケージ作成権限、名前の利用可否を確かめます。
`npm view` の 404 だけでは空きと判断できません。既存なら
`npm access list collaborators @usaturn/avatar-wardrobe` などで自分の書き込み権限を確認します。
他者のパッケージや、権限・公開先を確認できない場合は公開を中止します。認証情報をファイルやログに残さないでください。

## 版を決めて検証する

既に公開した名前と版の組は再利用できません。初版の次からは変更の互換性に応じて
`npm version patch --no-git-tag-version`（必要に応じて `minor` または `major`）で更新します。
`package.json` と `package-lock.json` の差分を確認し、版の変更を PR に含めます。

Node.js 24、npm、Linux で、対象のコミットに未コミットの変更がないことを確認します。
リポジトリのルートで次を実行します。以降は各工程でエラーがあれば中止してください。

```sh
git status --porcelain
git rev-parse HEAD
./scripts/verify.sh </dev/null
work=$(mktemp -d)
npm pack --json --pack-destination "$work" > "$work/pack.json"
cat "$work/pack.json"
tgz="$work/$(node -p 'require(process.argv[1])[0].filename' "$work/pack.json")"
tar -tzf "$tgz"
```

`prepack` で CLI とビルド処理を JavaScript に変換し、管理用 HTML・CSS・JS を同じ場所に配置します。
一覧で、これらのファイル、Astro のページとギャラリー、検索と表示に使うソース、README と
`package.json` だけが入っていることを確認します。写真、登録データ、個人の設定、秘密情報、
キャッシュ、生成済みギャラリー、テスト用の通信処理が入っていたら公開しません。

## 同じ配布物を導入して公開を予行する

```sh
mkdir "$work/browsers"
TGZ="$tgz" PLAYWRIGHT_BROWSERS_PATH="$work/browsers" \
  node --import tsx --input-type=module -e '
    import test from "node:test";
    import { exercise } from "./tests/package/installed.ts";
    test(t => exercise(t, process.env.TGZ, true));
  '
npm publish --dry-run --access public "$tgz"
```

上記のテストは、外部の空の作業先で `npm init -y`、`npm install --omit=dev` と Chromium の導入を行い、
実際のコマンドで初期化、架空の商品の取得、管理画面からの保存、ビルドを実行します。
再導入後のデータ保持と HTTP での検索・拡大も確認します。`tsx` は保守者側のテスト起動にだけ使います。
コミット SHA、名前・版、同梱一覧、4 操作と予行の結果を PR に記録します。
配布物を作り直した場合は同梱内容の確認からやり直します。

## 正式公開する場合

ここからは公開を承認された保守者が別途実施します。予行は公開権限を保証しません。
公開直前にレジストリ、アカウント、名前と版、認証要件を再確認し、検証済みの同じファイルを指定します。

```sh
npm publish --access public "$tgz"
npm view @usaturn/avatar-wardrobe version dist.integrity
```

表示された版と整合性情報を `pack.json` の `version` と `integrity` と照合します。
応答が途切れた場合も、再実行する前に公開状況を調べます。検証用の一時ディレクトリは確認後に片付けます。

詳細は npm の [アクセス権](https://docs.npmjs.com/cli/v11/commands/npm-access/)、
[版の更新](https://docs.npmjs.com/cli/v11/commands/npm-version/)、
[公開コマンド](https://docs.npmjs.com/cli/v11/commands/npm-publish/) を参照してください。
