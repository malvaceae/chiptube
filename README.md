# ChipTube

ブラウザでMIDI作品を聴き、Studioで制作し、投稿・共有するWebアプリです。Next.js App Routerを使い、APIと認証・ローカル開発用モックはCDK Blocksに置いています。主な画面はホーム、作品、Studio、投稿、設定です。

## 開発環境

- Node.js 26以降とnpmを使います。依存関係は `package-lock.json` で管理します。
- WebからCDK Blocksの型定義を直接参照します。初回の `npm run check` で `next typegen` が実行され、Next.jsの型情報が生成されます。CDK Blocksのクライアントは開発サーバー起動時に生成され、ビルドでも `prebuild` が生成します。

## 主な入口

- `app/`: Next.js App Routerの画面とルートレイアウト
- `cdk-blocks/index.ts`: API、認証、DB、ファイル保存のCDK Blocks定義
- `lib/`: MIDI処理、検証、検索などのアプリケーション処理
- `components/`、`hooks/`: 共通UIとクライアント側の状態・操作

## セットアップと起動

旧6本のマイグレーションを適用済みのローカルDBはデータを保全し、再利用せず別の空DBを使ってください。

```sh
npm ci
npm run check
npm run dev
```

CDK Blocksが3000番ポートで受け付け、内部3100番ポートで動くフロントエンドへ中継します。AWSアカウントやAWS認証情報は不要で、ローカルDB、FileBucket、認証モックを使います。起動するとローカル開発用データが作成・更新されるため、共有DBや本番データを使わないでください。停止は `Ctrl+C`、または `npm run dev:stop` です。開発サーバーはWebpackを使います。

## 検証コマンド

| コマンド                                                | 内容                                                     |
| ------------------------------------------------------- | -------------------------------------------------------- |
| `npm run check`                                         | Next.js型生成とTypeScript型検査、Oxlint、Oxfmtの確認     |
| `npm test`                                              | 単体テストとローカルDBを使うバックエンド結合テスト       |
| `npm run test:e2e`                                      | HTTP応答、初期HTML、APIのE2E確認                         |
| `npm run build`                                         | CDK Blocksクライアント生成後にTurbopackでNext.jsをビルド |
| `npx dsql-lint cdk-blocks/migrations/db/001_schema.sql` | DSQLのSQL直接検査 (`check` と `build` には含まれません)  |

E2Eは既定で3000番ポートを確認します。応答するアプリがあれば再利用するため、誤接続しないよう対象を確認してください。応答するアプリがなければ開発サーバーを起動してテスト後に停止します。別の対象を指定する場合は `TEST_URL` を使います。

E2EはブラウザでJavaScriptを実行した後の表示を検証しません。その確認にはブラウザを使ってください。

新規の空DBには `cdk-blocks/migrations/db/001_schema.sql` を適用します。

## ドキュメント

- [設計・仕様・開発検証の方針](DESIGN.md)
- [エージェント向け開発ルール](AGENTS.md)
- [SoundFontの出典](public/soundfonts/NOTICE.md)
