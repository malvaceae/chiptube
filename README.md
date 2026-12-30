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

| コマンド                                                | 内容                                            |
| ------------------------------------------------------- | ----------------------------------------------- |
| `npm run check`                                         | 型検査と静的チェック                            |
| `npm test`                                              | 単体・バックエンド結合テスト                    |
| `npm run test:e2e`                                      | HTTP応答、初期HTML、APIの確認                   |
| `npm run build`                                         | CDK Blocksクライアント生成後、Turbopackでビルド |
| `npx dsql-lint cdk-blocks/migrations/db/001_schema.sql` | SQL検査 (`check` と `build` には含まれません)   |

E2Eは `TEST_URL` で接続先を指定できます。未指定なら3000番のサーバーを再利用し、応答がなければ自動で起動・停止します。

JavaScript実行後の画面と操作は、ビルド版をブラウザで確認します。

## 資料

- [設計・仕様](DESIGN.md)
- [開発ルール](AGENTS.md)
- [SoundFontの出典とライセンス](public/soundfonts/NOTICE.md)
