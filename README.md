# ChipTube

ブラウザでMIDI作品を聴き、制作・投稿・共有するWebアプリです。

## ローカル開発

Node.js 26以降とnpmを使います。ローカル開発にAWS認証情報は不要です。

```sh
npm ci
npm run check
npm run dev
```

起動したら [http://localhost:3000](http://localhost:3000) を開きます。開発サーバーはWebpackを使います。停止は `Ctrl+C` または `npm run dev:stop` です。

## 検証

| コマンド                                                | 内容                                                |
| ------------------------------------------------------- | --------------------------------------------------- |
| `npm run check`                                         | 型検査と静的チェック                                |
| `npm test`                                              | 単体・バックエンド結合テスト                        |
| `npm run test:e2e`                                      | ローカル環境向けのHTTP・API検証とブラウザ回帰テスト |
| `npm run test:fonts`                                    | ローカル環境向けのブラウザフォント検証              |
| `npm run build`                                         | CDK Blocksクライアント生成後、Turbopackでビルド     |
| `npx dsql-lint cdk-blocks/migrations/db/001_schema.sql` | SQL検査 (`check` と `build` には含まれません)       |

E2Eはローカル開発・検証環境向けで、実行にはChromiumまたはChromeが必要です (実行ファイルのパスは `CHROME_PATH` で指定できます)。ブラウザ回帰テストでは `stubIdp` でログインし、ローカルDBに架空作品を作成して終了時に削除します。

`TEST_URL` でローカル接続先 (`localhost`、`127.0.0.1`、`::1`) を指定できます。未指定なら3000番のサーバーを再利用し、応答がなければ自動で起動・停止します。ブラウザ回帰テストは外部名前解決を遮断しローカルの `stubIdp` を使うため、ローカルホスト以外の `TEST_URL` ではエラーになります。

JavaScript実行後の画面と操作は、ビルド版をブラウザで確認します。

### フォント検証

`TEST_URL` に起動済みのローカル環境を指定して `npm run test:fonts` を実行します。E2Eでも同じ検証を行います。英語のStudioリンク、日本語の「人気」、ロゴとStudioの小節番号について、Chromiumが描画に使ったフォントを確認します。

オフラインでは、信頼済みのビルドから対応する `@font-face` のCSSとWOFF2ファイルを用意します。過去の開発出力を再利用せず、空の出力ディレクトリでNext.jsを起動します。Next.jsのフォントモックを使う場合は、CSSの `src: url(...)` がローカルの実ファイルを指すようにします。webpack版のローダーは、`/` で始まるパスからファイルを読み込みます。それ以外の値は文字列のままフォントデータになるため、HTTP 200でも検証に失敗します。Windowsでは実行ディレクトリとフォントを同じドライブに置き、ドライブ直下を起点とするパスを渡します。

検証時は、`FONT_TRUSTED_MEDIA` に信頼済みのWOFF2を直接含むディレクトリ、`FONT_REPORT_PATH` に証跡JSONの出力先を指定できます。画面ごとに新しいChromiumプロファイルを起動し、描画直後とフォント読み込み後を記録します。未使用のサブセットは `unloaded` として記録し、判定には配信されたフォントのバイト列と読み込み後の描画結果を使います。意図したフォールバックを含む箇所を追加するときは、対象の要素を絞り、必要なグリフ数だけ `fallbackGlyphs` に記載します。

## 資料

- [設計・仕様](DESIGN.md)
- [開発ルール](AGENTS.md)
- [SoundFontの出典とライセンス](public/soundfonts/NOTICE.md)
