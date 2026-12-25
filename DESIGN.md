# ChipTube 設計書 (ベース)

作成日: 2026年12月24日

## 1. 概要と目的

ChipTubeは、MIDIファイルの再生・投稿・共有を行うWebサービス (`https://chiptu.be/`) である。
本設計書は、既存の運用制約や旧コード構造に引きずられず、2026年12月時点の技術スタックで一からアプリケーションを再設計・構築するためのベース方針を定める。

### 基本方針

- **サービスの核**: MIDIの再生・投稿・共有というサービス前提は維持しつつ、画面構造・データモデル・MIDI再生基盤をゼロから再設計する。
- **創作機能の統合**: 再生・共有だけでなく、Web MIDI APIに対応したDAW的な制作画面 (`studio`) を新たに加え、制作から公開までをブラウザ上で完結できるようにする。
- **既存資産の扱い**: 既存S3バケット上のMIDIファイル、データ、投稿者情報は引き継げるものを移行対象とするが、旧システムのデータ構造や動画ID (チューンID) の体系には縛られない。

---

## 2. 技術スタック (2026年12月時点)

フレームワークやUIライブラリの初期セットアップ (`init` やコンポーネント追加) で自動導入される周辺パッケージは除外し、設計の軸となる主要技術のみを記載する。バージョンは2026年12月時点の確認系列であり、実装開始時の最新安定パッチを採用する。

| カテゴリ              | 採用技術                 | バージョン                                              | 選定理由・役割                                                                                                                                                   |
| --------------------- | ------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ランタイム**        | Node.js                  | 26 LTS                                                  | Active LTS。CI、ローカル開発、Lambdaランタイム (`NODEJS_26_X`) を26系で統一する。                                                                                |
| **バックエンド基盤**  | AWS CDK Blocks           | `aws-cdk-blocks` 1.x                                    | ローカルモックとAWS本番環境を同一コードで扱う。GA版 (`cdk-blocks/`) 構成で新規構築する。                                                                         |
| **認証**              | Auth                     | `@aws-cdk-blocks/bb-auth` 1.x                           | セッション・OIDC認証。Cognitoを使わない `store: 'builtin'` 構成でGoogleと直接連携し、ローカルとsandboxでは `stubIdp()` で動作する。                              |
| **データベース**      | Database / Kysely        | `@aws-cdk-blocks/bb-database` 1.x / `kysely` 0.29系     | Aurora DSQL (PostgreSQL互換) と型安全なクエリビルダー。                                                                                                          |
| **ストレージ**        | FileBucket               | `@aws-cdk-blocks/bb-file-bucket`                        | S3ベースのMIDIファイル・関連アセット管理と署名付きURL発行。                                                                                                      |
| **ホスティング**      | Hosting / OpenNext       | `@aws-cdk-blocks/hosting` 1.x / `@opennextjs/aws` 4.3系 | CloudFront + S3 + Lambda SSRによるNext.jsホスティング。Next.js 16.5系の `@next/safe-image-optimization` 対応に4.3系が必要 (`sandbox:preview` で実動作確認済み)。 |
| **AWS CDK**           | aws-cdk-lib / constructs | `2.279` 系 / `10.8` 系                                  | GA版CDK Blocksの動作要件を満たす安定版。                                                                                                                         |
| **Webフレームワーク** | Next.js                  | 16.5系                                                  | App Router / Server Components / Deployment Adapters API対応。                                                                                                   |
| **UIライブラリ**      | React / React DOM        | 19.3系                                                  | `ViewTransitions` や `Fragment Refs` 等を含む安定版。                                                                                                            |
| **言語**              | TypeScript               | 7.1系                                                   | Go製ネイティブコンパイラ (`tsgo`)。Next.js 16.3+で公式サポート済み。                                                                                             |
| **CSS**               | Tailwind CSS             | 4.3系                                                   | ユーティリティファーストのスタイリング基盤。                                                                                                                     |
| **Lint / Format**     | Oxlint / Oxfmt           | `1.99` 系 / `0.84` 系                                   | 高速な静的解析とフォーマット。                                                                                                                                   |

### TypeScript 7 採用時の注意点

- `aws-cdk-blocks` の `generateSpec` (`npm run spec`) はOpenRPC仕様ファイル (`blocks.spec.json`) を出力し、Swift・Kotlin・Dart等のネイティブクライアント向けSDK生成に使う機能であり、TypeScript 7環境では利用できない。
- ChipTubeはNext.jsによるWebフロントエンド中心の構成であり、`cdk-blocks/index.ts` から型定義が直接透過するため `generateSpec` は不要。通常の型チェック (`tsc --noEmit`) とNext.jsビルドは問題なく利用できる。
- `typegen` (`npm run typegen`) も、TypeScript 7に従来のコンパイラAPIがないため利用できない。Hostingの `getSecret` / `getConfig` のキー名は型で検査されないため、キー名の誤りに注意する。

---

## 3. システム構成

```text
[Browser]
  ├─ Next.js App Router (SSR / Client Components)
  ├─ Audio Engine (Web Audio API / AudioWorklet)  ← 再生ページ・Studioで共通利用
  └─ Web MIDI API                                 ← Studio画面でのMIDI入出力
        │
        ▼ HTTPS (CloudFront)
[AWS Hosting (@aws-cdk-blocks/hosting + OpenNext)]
  ├─ Static Assets (S3)
  ├─ Next.js SSR Lambda (Node.js 26)
  └─ API / Auth Routes (AWS CDK Blocks)
        ├─ Auth (@aws-cdk-blocks/bb-auth) ── Google OAuth (/cdk-blocks/auth/callback)
        ├─ Database (@aws-cdk-blocks/bb-database) ── Aurora DSQL
        ├─ FileBucket (@aws-cdk-blocks/bb-file-bucket) ── S3 (MIDIファイル)
        └─ Secret ── AWS Secrets Manager (OAuth Client ID / Secret等)
```

---

## 4. 認証

- **認証方式**: `Auth` を `store: 'builtin'` で構成し、本番のGoogleログインは `type: 'oidc'` のプロバイダー (issuer: `https://accounts.google.com`) として直接連携する。Cognito経由 (既定の `store`) では `stubIdp()` を利用できないため採用しない。
- **OAuthコールバックURL**: `Auth` の既定値 `/cdk-blocks/auth/callback` を使う。DNS切り替え前に、Google Cloudの承認済みリダイレクトURIへ `https://chiptu.be/cdk-blocks/auth/callback` を追加する。稼働中の環境が使う登録済みURIは、切り替えが完了するまで削除しない。
- **資格情報管理**: Google OAuthのClient ID / Client Secretは `Secret` (AWS Secrets Manager) で管理し、ローカル開発時は環境変数またはCDK Blocksのローカル設定で代替する。
- **ユーザー識別と既存ユーザー紐付け**:
  - 通常はOIDCのユーザー識別子 (`oidcUserId`) を基準にユーザーアカウントを一意に紐付ける。
  - 旧環境のCognitoからGoogleとの直接連携へ移行するため、既存ユーザーの識別子は変わる。Googleログイン時に、IDトークンの `email_verified === true` を検証したうえで `email` をキーに既存ユーザーレコードへ自動紐付けし、`oidcUserId` を更新する。
- **検証環境の認証**: `stubIdp()` はローカル開発とsandboxでのみ動作し、本番スタックに含めるとデプロイ前の合成 (synth) でエラーになる。`getDeploymentType()` でプロバイダーを切り替え、`'production'` ではGoogle、それ以外では `stubIdp()` を使う。sandboxの `stubIdp()` は資格情報なしでログインできるため、sandboxには実データを置かない。

---

## 5. データモデルと既存データ引き継ぎ

旧システムのテーブル構造やID体系には縛られず、Aurora DSQL + Kysely前提で正規化されたスキーマを新規設計する。

### 5.1 扱う概念と設計方針

具体的なテーブル名やカラム定義は実装時のマイグレーション・型定義で決定し、本設計書ではドメインモデルと設計方針のみを定義する。

- **扱う概念**: ユーザー、チューン (作品情報とMIDIファイル)、タグ、コメント、いいね、再生数
- **ID体系**: URLに適した新しい一意ID (例: NanoID / UUIDv7等) を採用し、旧動画ID体系は引き継がない。
- **公開状態**: 初期実装は「公開 / 下書き」の2状態とし、後から「限定公開 (URL共有のみ)」を追加しやすい設計にする。
- **集計・負荷考慮**: Aurora DSQLの特性を踏まえ、1再生ごとに履歴行をINSERTする方式は避け、再生数・いいね数・コメント数は集計やカウンターとして扱う。
- **Studio下書きデータ**: `/studio` での編集中のプロジェクトはローカル (IndexedDB) への自動保存を基本とし、クラウド上での下書き・再編集まで対応するかどうかは実装時に決定する。

### 5.2 既存データの引き継ぎ方針

- **必須移行対象**: 既存S3バケット上のMIDIファイル、作品メタデータ、投稿者情報。
- **任意移行対象**: コメントおよびいいねは、作品・投稿者IDのマッピングにより無理なく移行できる範囲で同時に引き継ぐ。再生数は移行必須としない。
- **移行方法**: 既存S3のキー構造 (`protected/<CognitoIdentityId>/...`) からMIDIファイルを抽出・変換し、新スキーマおよび新 `FileBucket` へインポートする移行スクリプトを用意する。旧サムネイル画像や旧仕様固有の不要フィールドは整理し引き継がない。

### 5.3 データ削除・ライフサイクル

- 作品の削除およびアカウント削除時は、DBレコードの削除とあわせて、S3 (`FileBucket`) 上のMIDIファイルも整合させて削除する。

---

## 6. 画面・機能設計

### 6.1 公開・共有機能

ホームおよび再生画面はYouTube風のシンプルで即座に聴ける構成とし、余計な紹介バナーを省いて音楽を主役に据える。

- **共通ヘッダー**: ロゴ、主ナビ (`Home` / `Studio`)、中央の検索バー (`/` キーフォーカス対応)、右上の投稿ボタンとアカウントメニュー (マイチャンネル・いいね一覧・設定・テーマ3択 `Auto / Dark / Light`・言語切替 `EN / JA`)。
- **ホーム (`/`)**: 1行の人気タグチップバーと並び替え (`Latest` / `Popular`)、枠なしフラットなYouTube型の16:9カード一覧。カード上のボタンから1クリックで試聴でき、画面下部の常駐ミニプレイヤーで再生しながら別ページや別チューンを探せる。
- **チューン再生・共有ページ (`/tunes/[id]`)**:
  - 左メイン + 右関連チューン (フラットな横並びリスト) の2カラム構成。パネル枠で囲い込まず細い区切り線で整理する
  - 16:9再生ステージ: 下部88鍵 (A0 ~ C8) に上からノートが降ってくる縦落ちビジュアライザー (`BPM / BEAT` 表示・発音中の鍵盤がトラックカラーで発光)、再生前は中央にミニマルな `▶` ボタン、再生中は下部オーバーレイ操作バー (シーク・再生/一時停止・音量/ミュート・ループ・テンポ変更・フルスクリーン)、キーボード操作 (`Space`・`←`/`→`・`M`・`F`)
  - プレイヤー直下の細い1行ストリップにGM音色名付きのチャンネル別ミュート/ソロミキサーを配置し、いいね、コメント、共有URL・OGP対応、本人向けその場編集、および再生中のMIDIをそのままStudioへ開く連携 (`Open in Studio`) を提供する
- **サムネイル方針**: ユーザーによる画像アップロードは設けず、MIDIの音符配置 (時間×音高×トラック色) を軽量JSON化し、下端に極薄の鍵盤シルエットを添えた16:9ミニチュアSVGを自動生成する。
- **ユーザーページ (`/users/[username]`)**: 投稿作品一覧、プロフィール表示
- **初期スコープ外**: アプリ内フィードバック送信機能は初期実装では設けない。

### 6.2 投稿・マイページ機能

- **MIDIアップロード (`/upload`)**: SMF (`.mid` / `.midi`) のドラッグ&ドロップ対応アップロード、ローカル試聴プレイヤー、メタデータ解析 (BPM・トラック数・再生時間)、タイトル・説明入力、公開設定
- **マイページ / 設定 (`/settings`)**: プロフィール編集、投稿作品の管理・編集・削除、いいねした作品一覧、アカウント削除

### 6.3 Studio画面 (`/studio`) — Web MIDI API対応DAW

ホームや再生画面と切り分け、Studioのみフル幅の2ペイン (左トラックラック＋右全面ピアノロール) による本格DAWワークスペースを提供する。

- **Web MIDI API連携**:
  - 外部MIDIキーボード・コントローラーの接続検出と入力受信 (`navigator.requestMIDIAccess()`)
  - リアルタイム録音 (クオンタイズ入力) およびMIDI出力 (オプション)
- **編集機能**:
  - マルチトラック管理 (トラック追加、SF2/PSG音色割り当て、ミュート/ソロ、ボリューム/パン)
  - ピアノロールエディタ (クリック追加、ドラッグ移動、右端ドラッグ伸縮、ベロシティ編集、グリッドスナップ、他トラックのゴーストノート表示、オクターブ切替、Undo/Redo)
  - テンポ (BPM)・小節数設定、プロジェクトのローカル自動保存 (IndexedDB)、既存 `.mid` や再生ページからの読み込み
- **書き出し・投稿連携**:
  - 標準MIDIファイル (SMF) としてのエクスポート
  - StudioからワンクリックでChipTubeへアップロード・下書き保存/公開するフロー

### 6.4 認可の境界 (ログイン要否)

- **未ログインで利用可能**: ホーム (`/`)、チューン再生・共有 (`/tunes/[id]`)、ユーザーページ (`/users/[id]`) の閲覧・再生、および `/studio` での制作・再生・IndexedDB保存・SMF書き出し。
- **ログイン必須**: 作品のアップロード (`/upload`)、Studioからの投稿・公開、作品の編集・削除、いいね・コメント、マイページ設定 (`/settings`)。

### 6.5 デザイン・UI方針

旧来の無骨な汎用UIから刷新し、「モダンなハードウェアシンセ / ミニマルDAW」をコンセプトに、チップチューンの遊び心とDAWの機能美を両立させる。実装時のばらつきを防ぐため、以下のトークンと規則を共通基準とする。

- **カラートークン (Darkデフォルト)**:
  - **Canvas (最背面)**: `#0B0D12`
  - **Surface (カード・パネル)**: `#131620`
  - **Elevated (入力欄・ホバー・メニュー)**: `#1B202E`
  - **Border (区切り線)**: `#262C3D` (`1px solid`)
  - **Text (主 / 補助)**: `#F1F5F9` / `#94A3B8`
  - **Primary Accent (再生・主要CTA・フォーカス)**: `#22D3EE`
  - **Danger / Record (録音・削除)**: `#F43F5E`
  - **Lightモード時**: Canvas `#F5F5F0` / Surface `#FFFFFF` / Border `#E2E2DA` / Text `#18181B`
- **トラック・波形パレット (固定8色循環)**:
  - ピアノロールのノート、自動生成サムネイルの波形、`/studio` のトラックヘッダは `#22D3EE`、 `#F59E0B`、 `#FB7185`、 `#A78BFA`、 `#34D399`、 `#60A5FA`、 `#FB923C`、 `#A3E635` の8色を順に割り当て、再生ページと `/studio` で統一する。
- **形状・シャドウ・ディテール規則**:
  - 通常のカードやパネルではドロップシャドウを原則禁止とし、背景色の明度差と `1px` ボーダーのみで階層を表現する (モーダル・ポップオーバーのみ例外)。
  - 角丸はボタン・入力欄・バッジを `4px`、カード・パネル・モーダルを `6px` に統一する。
  - 再生インジケーターやMute/Solo等のステータス表示にLED風のディテールを取り入れ、全面ドット絵化による可読性低下は避ける。
- **UI言語・国際化 (i18n)**:
  - 既定のUI言語は英語 (`lang="en"`) とする。
  - 後から日本語等へ言語切り替えを追加できることを前提とし、UI文言はレイアウトやロジックと密結合させない構成で実装する。
- **タイポグラフィ (3層固定)**:
  - **UI・本文**: `Inter` + `IBM Plex Sans JP` (英語UIと日本語の投稿内容・将来の日本語UIに対応)
  - **数値・計器**: BPM・再生時間・ノート名・ベロシティ・ショートカット表示には必ず `JetBrains Mono` + `tabular-nums` を適用する。
  - **アクセント**: ロゴ (`ChipTube`) や小さなバッジ等の限定的な箇所のみ `Silkscreen` を使用する。

---

## 7. MIDI再生アーキテクチャ (再設計)

旧実装のコードやライブラリ構成を引きずらず、SoundFont 2.xおよびSMF / MIDI仕様をベースに、再生ページとStudio画面で共通利用できるオーディオ/MIDIエンジンを一から設計する。

- **設計とリファレンスの方針**:
  - アーキテクチャはWeb Audio API / `AudioWorklet` およびStudio連携に合わせてTypeScriptでクリーンに構築する (MIDI IR層、チャンネル・シーケンサー層、シンセ・ボイス層の分離)。
  - SoundFont仕様書の解釈が割れやすい数式・挙動 (Modulator計算、cent/timecent/centibel変換、Exclusive Class、Sustain中のNote Off、Keynumスケーリング等) は [FluidSynth](https://github.com/fluidsynth/fluidsynth) を挙動リファレンスとして参照する。
- **SoundFont資産の再利用**:
  - `main` の `public/samples/` にあるパブリックドメインの分割済みSF2ファイル (`0000.sf2` ~ `007f.sf2`、およびドラム用の `8000.sf2`) をそのまま `public/soundfonts/` に引き継ぎ、使用される音色プリセットのみをオンデマンドで読み込む。
  - パブリックドメインの出典記録は `public/soundfonts/NOTICE.md` に残し、読み込み・解析・再生処理は新設計に合わせて書き直す。
- **再生コア**: Web Audio API + `AudioWorklet` による低遅延・高精度なタイミングスケジューリング (メインスレッド負荷による音ズレ防止)。同時発音数 (ポリフォニー) に上限とボイススチールを設け、ペダル多用や和音連打時のCPU過負荷・音切れを防ぐ。
- **音源拡張性**: SF2サンプラー再生を基本としつつ、ChipTubeの世界観に合うチップチューン向けシンセサイザー (PSG/FM波形等) も扱える構成にする。
- **SMFパーサー / エンコーダー**: 再生ページの読み込み、Studio画面の編集・Web MIDI入力、SMF書き出しで共通の型安全なMIDIデータ構造 (IR) を用いる。

---

## 8. 非機能要件・セキュリティ・テスト方針

- **MIDIファイル検証とサイズ・データ上限**:
  - Lambdaの同期ペイロード上限 (6MB) を避けるため、MIDIファイルのアップロード/ダウンロードはLambdaを通さず `FileBucket` (S3署名付きURL) で直接転送し、署名付きURL側でもサイズ上限 (推奨: 1 ~ 2MB) を強制する。
  - 解析時にSMFヘッダ (`MThd`) の妥当性検証を行い、最大トラック数・ノート数上限を設けてブラウザのメモリ枯渇やフリーズを防ぐ。
- **API入力検証・保護**:
  - Zod等による入力スキーマ検証、コメント・タイトル・タグ等の文字数・件数上限、一覧取得件数 (`LIMIT`) 上限、XSS対策を設ける。
  - 書き込み操作は認証必須とし、初期段階ではアプリ側の自前レート制限は実装しない (スパム対策が必要になった場合はWAFまたは `KVStore` で追加対応する)。
- **OGP・共有対応**:
  - `/tunes/[id]` で曲名・投稿者・再生時間等の動的メタデータとOGPを生成し、SNS共有時の視認性を確保する。
- **ブラウザ互換性**:
  - Web Audio APIの自動再生制限に対応し、再生開始・Studio発音時にユーザー操作を起点として `AudioContext.resume()` を実行する。
  - Web MIDI API非対応ブラウザ (iOS Safari / Firefox等) でも `/studio` のピアノロール編集とソフトシンセ再生は利用可能とし、外部MIDIデバイス接続UIのみ非対応案内を出して縮退動作させる。
- **テスト戦略**:
  - SMFパーサー / エンコーダー、MIDI IR変換、SF2パラメータ計算等のピュアロジックに対してユニットテストを整備する。
  - 認証・DB・FileBucketを含むAPI結合動作はCDK Blocksのローカルモック環境および `sandbox` 環境で検証する。

---

## 9. 開発・運用・本番切り替えフロー

1. **ローカル開発 (`npm run dev`)**: AWS認証情報なしでCDK Blocksのローカルモック環境 (ローカルDB、ローカルFileBucket、`stubIdp()`) を起動して開発する。
2. **静的検証 (`npm run check`)**: TypeScript 7 (`tsc --noEmit`)、Oxlint (`oxlint`)、Oxfmt (`oxfmt --check`) を一括実行する。
3. **検証環境 (`npm run sandbox` / `npm run sandbox:preview`)**: 個人用AWSサンドボックス環境へデプロイし、`stubIdp()` を用いて、ログインを伴う操作を含む実環境での動作を確認する。`sandbox` はバックエンド (Aurora DSQL、S3等) のみをデプロイするため、SSRを含む確認には `sandbox:preview` を使う。
4. **並行構築と本番切り替え (`npm run deploy` / GitHub Actions)**:
   - 既存の稼働環境を残したまま新しい本番スタックを並行構築して既存データを移行し、一時URLで閲覧・再生と移行データを確認したうえで `chiptu.be` のDNSを新環境へ切り替える。
   - 切り替え前の本番スタックでは、`stubIdp()` を使えず、一時URLもGoogleに登録しないためログインできない。ログインを伴う操作は、切り替え前にsandboxで確認を終えておく。
   - DNS切り替え後、Google OAuthでのログイン疎通と既存ユーザーの紐付けを確認し、以降は `main` ブランチへのpushでチェックと本番環境への自動デプロイを実行する。
