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
| `npm run build`                                         | CDK Blocksクライアント生成後、Turbopackでビルド     |
| `npx dsql-lint cdk-blocks/migrations/db/001_schema.sql` | SQL検査 (`check` と `build` には含まれません)       |

E2Eはローカル開発・検証環境向けで、実行にはChromiumまたはChromeが必要です (実行ファイルのパスは `CHROME_PATH` で指定できます)。ブラウザ回帰テストでは `stubIdp` でログインし、ローカルDBに架空作品を作成して終了時に削除します。

`TEST_URL` でローカル接続先 (`localhost`、`127.0.0.1`、`::1`) を指定できます。未指定なら3000番のサーバーを再利用し、応答がなければ自動で起動・停止します。ブラウザ回帰テストは外部名前解決を遮断しローカルの `stubIdp` を使うため、ローカルホスト以外の `TEST_URL` ではエラーになります。

JavaScript実行後の画面と操作は、ビルド版をブラウザで確認します。

## 資料

- [設計・仕様](DESIGN.md)
- [開発ルール](AGENTS.md)
- [SoundFontの出典とライセンス](public/soundfonts/NOTICE.md)
