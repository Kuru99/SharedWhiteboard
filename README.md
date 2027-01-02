# シェアホワ

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**シェアホワ** は，複数人が同じホワイトボード上でリアルタイムに描画・編集できるWebアプリケーションです．ボードのURLや招待リンクを共有することで，離れた場所にいるユーザーとも同じボードを利用できます．

- **公開サイト:** https://kuru99.github.io/SharedWhiteboard/
- **リポジトリ:** https://github.com/Kuru99/SharedWhiteboard

> **稼働について:** 公開環境はRenderの無料プランを利用しています．無料枠の制限やインスタンスの起動状態などにより，アクセスやボード作成に時間がかかったり，利用できなくなったりする場合があります．また，無料版のRedis（Key Value）はデータが永続化されないため，再起動すると保存されているデータがすべて失われます．作成したボードや描画内容も復元できません．

---

## 目次

- [主な機能](#主な機能)
- [画面・操作](#画面操作)
- [UI・UX設計](#uiux設計)
- [システム構成](#システム構成)
- [技術スタック](#技術スタック)
- [データの管理とリアルタイム同期](#データの管理とリアルタイム同期)
- [認証・権限管理](#認証権限管理)
- [API](#api)
- [ディレクトリ構成](#ディレクトリ構成)
- [ローカル開発環境](#ローカル開発環境)
- [GitHub Actionsによるテスト](#github-actionsによるテスト)
- [環境変数](#環境変数)
- [ライセンス](#ライセンス)

## 主な機能

- 複数ユーザーによるリアルタイム描画同期
- ペン・消しゴム・テキスト入力・Undo・全消去などの操作
- キャンバス位置のパン移動（マウス・2本指タッチ）と位置リセット
- 公開ボード・プライベートボードの作成と一覧管理
- 編集者・閲覧者の権限分離（色だけでなくアイコン・ラベルで識別）
- 招待リンクによる編集者・閲覧者の招待（URLコピー機能・フィードバック付き）
- ボード作成者によるボード削除（共通モーダルでの確認・処理中の二重実行防止）
- 管理者ページからのボード一覧確認・検索・削除（確認モーダル付き）
- スマートフォン・タブレットを含むレスポンシブ表示とタッチ操作対応

## 画面・操作

1. 公開サイトを開き，ボード一覧から既存のボードを選択するか，新しいボードを作成します．
2. 公開ボードは参加時に編集用セッションが発行されます．
3. プライベートボードでは，編集用または閲覧用パスワードを入力して参加します．
4. プライベートボードの編集者は，編集者用・閲覧者用の招待リンクを発行できます．
5. 公開ボードはボードURL，プライベートボードは招待リンクを共有して他のユーザーを招待できます．

### 公開ボードとプライベートボード

| 種類 | 参加方法 | 権限 |
|---|---|---|
| 公開ボード | ボードを選択して参加 | 参加者は編集可能 |
| プライベートボード | パスワードまたは招待リンク | 編集者・閲覧者を区別 |

プライベートボードの作成時には，編集用パスワードと閲覧用パスワードが自動生成されます．作成直後に表示されるため，必要な相手に安全な方法で共有してください．

## UI・UX設計

UI再設計では，**「洗練されているけれど，冷たくない．」** をコンセプトにしています．Apple Human Interface Guidelines の汎用的な設計原則（明確さ・一貫性・操作の分かりやすさ・誤操作防止・アクセシビリティ）を参考にしつつ，固有のUIを模倣するのではなく，セージグリーン（`#4e6b57`）と温かみのある背景色（`#faf9f6`）のデザイントークンや独自の手描き風アイコンで統一しています．

- **キャンバスを主役にする構成:** 描画領域は白背景と控えめな境界線に抑え，開閉式サイドバーと画面下部のコンパクトなアイコン中心ツールバーによって描画領域を確保しています．
- **情報整理と誤操作防止:** ペン・消しゴム・テキスト・描画設定・Undo・その他メニューをメインツールバーに集約し，移動モード・サイズ変更・位置リセット・非表示・全消去はその他メニューにまとめています．ボード削除は確認モーダルを経由し，処理中はボタン無効化と二重送信防止を行います．
- **一貫した通知とフィードバック（部分移行）:** 招待リンク参加の成否や通信エラー，公開ボード接続準備失敗などの通知はアプリ内通知に，ボード削除確認（サイドバーおよび管理者ページ）は共通モーダルに移行しています．ただし，一部にはブラウザ標準ダイアログが残っています（`AppHeader.tsx` のURLコピー失敗時の `alert()`，`Whiteboard.tsx` のキャンバス全消去確認時の `window.confirm()`）．
- **アクセシビリティ:** 状態や権限を色だけで区別せずテキスト・アイコンを併用し，`role="status"` / `role="alert"` による通知，モーダルのフォーカストラップ（`Tab` / `Shift+Tab`）・`Escape` 閉じ・フォーカス復帰，背景要素の `inert` 制御，IME変換中の誤送信防止に対応しています．
- **モバイル・レスポンシブ配慮:** PC・タブレット・スマートフォン（縦画面・小型画面・横画面）で破綻しないレイアウトとし，セーフエリア考慮，タッチスクロール可能なポップオーバー，表示領域内にクランプされるテキスト入力オーバーレイを採用しています．

## システム構成

```text
┌──────────────────────────────┐
│          Browser             │
│      React / TypeScript      │
│                              │
│  Canvas描画・画面・状態管理   │
└──────────────┬───────────────┘
               │
        HTTP API / WebSocket
               │
┌──────────────▼───────────────┐
│          Go Server           │
│                              │
│  HTTP API                    │
│  WebSocket                   │
│  セッション・権限の検証       │
│  描画状態・Undo処理           │
└──────────────┬───────────────┘
               │
         Redis Commands
               │
┌──────────────▼───────────────┐
│            Redis             │
│                              │
│  ボード情報・描画状態         │
│  セッション・招待情報         │
│  Undo履歴                    │
│  Pub/Sub                     │
└──────────────────────────────┘
```

### フロントエンド

ReactとTypeScriptで画面を構成し，HTML Canvasを使って描画します．ユーザー操作に応じて描画データをWebSocketでバックエンドへ送信し，他の参加者から届いたデータをCanvasへ反映します．

### バックエンド

GoでHTTP APIとWebSocketサーバーを実装しています．ボードの作成・参加・削除や，セッションの検証，描画データの保存・配信を担当します．

### Redis

ボード情報や描画状態などの共有データを保存します．また，Pub/Subを利用して，あるバックエンドインスタンスで受け取った描画データを他のインスタンスにも配信します．

## 技術スタック

| 分類 | 技術 |
|---|---|
| フロントエンド | React 18，TypeScript，Vite |
| 描画 | HTML Canvas |
| バックエンド | Go 1.22 |
| HTTP / WebSocket | Go net/http，Gorilla WebSocket |
| データストア・メッセージ配信 | Redis 7，go-redis |
| ID生成 | google/uuid |
| テスト | Vitest（フロントエンド単体），Go testing（単体・API・統合），Playwright（E2E） |
| CI/CD | GitHub Actions |
| ローカルRedis・テスト環境 | Docker Compose |
| フロントエンド公開 | GitHub Pages |
| バックエンド公開 | Render |

## データの管理とリアルタイム同期

### WebSocketによる描画同期

ブラウザはボードIDとアクセストークンを指定してWebSocket接続を行います．接続時にバックエンドがセッションを検証し，参加者のロールをクライアントへ通知します．

描画操作などのメッセージはJSON形式で送受信します．サーバー側では接続先のボードIDをメッセージに付与し，メッセージの種類に応じて状態を更新します．

### Redis Pub/Subによる配信

描画状態を更新した後，RedisのPub/Subチャンネル `whiteboard-draw` にメッセージをPublishします．各バックエンドインスタンスは同チャンネルをSubscribeしており，受信したメッセージを自分に接続している該当ボードのWebSocketクライアントへ配信します．

これにより，同じRedisを利用する複数のバックエンドインスタンスに接続が分散していても，インスタンスをまたいだ描画共有ができます．

ボード削除時には `whiteboard-board-deleted` チャンネルで通知し，各インスタンスが該当ボードのWebSocket接続を閉じます．

### 描画状態とUndo履歴

- ボードごとの描画状態はRedisのリストに保存します．
- 新しく接続したユーザーには，保存済みの描画メッセージを送信してボードの状態を復元します．
- Undo履歴はGuestIDごとに分けて管理し，他のユーザーの操作履歴を誤って取り消さないようにしています．
- Undo履歴は最大50操作を保持しています．
- 描画状態の更新やUndo処理にはRedis Luaスクリプトを利用し，関連するRedis操作をサーバー側でまとめて実行します．

## 認証・権限管理

本アプリケーションはアカウント登録・ユーザー認証基盤を持たず，ブラウザごとに発行されるGuestID・各種トークンを使って利用者識別と権限管理を行います．

| 認証情報 | 用途 | 保存・管理 |
|---|---|---|
| GuestID / Guest Token | 利用者識別とUndo履歴の本人確認 | フロントエンドの `localStorage` に保存．RedisにはGuest TokenのSHA-256ハッシュを保存 |
| Owner Token | ボード削除，自分のプライベートボード一覧取得，非公開ボード情報取得時の所有者検証 | フロントエンドの `localStorage` に保存．RedisにはSHA-256ハッシュを保存 |
| Session Token | ボードへのアクセスとロール・GuestIDの確認 | Redisに30日間保存．フロントエンドでは `sessionStorage` を使用 |
| Invite Token | 招待リンクから参加セッションを発行 | Redisに保存（TTLなし） |
| パスワード（プライベートボード） | 編集用・閲覧用の入室認証 | 新規ボードはPBKDF2-HMAC-SHA256でハッシュ化してRedisに保存 |

### ロール

- **Editor:** 描画・テキスト追加・Undo・全消去などの編集操作が可能です．
- **Viewer:** ボードの閲覧が可能です．描画・テキスト追加・Undo・全消去のメッセージはサーバー側で拒否します．

### GuestIDとGuest Token

- GuestIDとGuest Tokenはフロントエンドの `localStorage` に保存し，再読み込み・再接続・別ボード参加時に再利用します．
- Guest Tokenはサーバー側で32バイトの乱数から生成し，SHA-256ハッシュをRedis（`whiteboard-guest:{guestId}`）に保存します．
- 登録済みのGuestIDを再利用する場合は，対応するGuest Tokenを定数時間比較で検証します．トークンが欠落または不一致の場合は `401 Unauthorized` で拒否します．
- 未登録のGuestIDが指定された場合やGuestIDが未指定の場合は，クライアント指定値をそのまま採用せず，サーバー側で新しいGuestID（`guest-{uuid}`）とGuest Tokenを発行して返却します．
- ボード作成時に新規発行したGuest Tokenは，ボード作成処理（`createBoardAtomically`）が失敗した場合にRedisから削除してロールバックします．

### Owner Token

- ボード作成時に発行され，フロントエンドの `localStorage` に保存されます．
- Redis（`whiteboard-owner:{boardId}`）にはトークンそのものではなくSHA-256ハッシュを保存し，定数時間比較で検証します．
- 通常のボード削除（`POST /api/boards/delete`），自分のプライベートボード一覧取得（`POST /api/boards/mine`），および非公開ボードの情報取得（`GET /api/boards/info` の `X-Owner-Token`）で検証に使用します．
- 管理者向け操作は別途 `ADMIN_TOKEN`（`X-Admin-Token` ヘッダー）によって保護しています．

### セッション

- Session TokenにはボードID，ロール，検証済みGuestIDを紐付け，Redisに30日間保存します．
- WebSocket接続時や非公開ボード情報取得時にはサーバー側でトークンを検証し，クライアントから申告されたロールやGuestIDだけでは権限を判断しない構成です．

### パスワード

- 新規に作成するプライベートボードの編集用・閲覧用パスワードは，Go標準ライブラリによるPBKDF2-HMAC-SHA256でハッシュ化してRedisに保存します．
  - 反復回数: 210,000回
  - ソルト: 16バイト（乱数）
  - 導出鍵長: 32バイト
  - 保存形式: `$pbkdf2-sha256$i=210000$<salt>$<derived-key>`
- 平文パスワードはボード作成直後のレスポンスで一度だけ返し，ハッシュ値（`edit_password_hash` / `view_password_hash`）はAPIレスポンスに含めません．
- 既存の平文パスワードを持つプライベートボードとの互換性のため，ハッシュが未設定の旧データに限り定数時間比較で照合し，正しいパスワードでの入室成功時にハッシュ化して平文フィールドを消去・更新します（遅延移行）．
- ただし，本更新以降一度もパスワード入室が行われていない既存プライベートボードについては，Redis上に平文パスワードが残っている可能性があります．全件即時移行が必要な場合は別途移行処理の実施が必要です．

### セキュリティ上の注意

- **アカウント認証基盤の不在:** アカウント登録やログイン基盤を持たないため，本人確認はブラウザに保存されたトークンに依存します．
- **`localStorage` 保存とXSSリスク:** Guest TokenおよびOwner Tokenはフロントエンドの `localStorage` に保存されるため，将来的にXSSが発生した場合にブラウザ内のトークンが窃取されるリスクは残ります．
- **招待リンクの取り扱い:** 招待リンクを知っている人は，そのリンクに設定されたロールで参加できます．招待トークンはボードが削除されるまで有効で，現状は有効期限や個別の失効機能を設けていません．
- **既存平文データの残存可能性:** 上記のとおり，未入室の既存プライベートボードには平文パスワードが残っている可能性があります．

## API

ベースURLはバックエンドのURLです．以下は現行実装の主なエンドポイントです．

### ボード

| Method | Endpoint | 説明 |
|---|---|---|
| GET | `/api/boards` | 公開ボードの一覧を取得（`ownerId` クエリによる非公開ボード取得は無効） |
| POST | `/api/boards/mine` | `owner_tokens` を受け取り，Owner Token検証に成功した自分のプライベートボードと公開ボードを取得 |
| POST | `/api/boards/create` | ボードを作成．プライベートボードは初回のみ平文パスワードを返し，ハッシュ値は返さない．必要に応じて `guest_id` / `guest_token` も返却 |
| POST | `/api/boards/delete` | Owner Tokenを検証してボードを削除 |
| POST | `/api/boards/join` | 公開ボードまたはプライベートボードに参加し，Session Tokenを発行．任意の `guest_id` / `guest_token` を受け取り，新規発行時はレスポンスに `guest_id` / `guest_token` を含める |
| GET | `/api/boards/info?boardId={id}` | ボード情報を取得．公開ボードは認証不要．プライベートボードは有効なSession Token（`X-Access-Token` / `Authorization: Bearer` / `accessToken` クエリ）または `X-Owner-Token` が必須（未認証時 `401`）．パスワードやハッシュ値は返さない |

※ 不正な `visibility` を持つボードへの `POST /api/boards/join` は，GuestIDやSessionを発行せず `400 Bad Request` で拒否します．

### 招待

| Method | Endpoint | 説明 |
|---|---|---|
| POST | `/api/boards/invite/create` | Editor権限を持つユーザーが招待リンクを発行 |
| POST | `/api/boards/invite/use` | 招待トークンを利用して参加し，Session Tokenを発行．任意の `guest_id` / `guest_token` を受け取り，新規発行時はレスポンスに `guest_id` / `guest_token` を含める |

### 管理者

| Method | Endpoint | 説明 |
|---|---|---|
| GET | `/api/admin/boards` | 公開・プライベートを含む全ボードを取得（`X-Admin-Token` 必須） |
| POST | `/api/admin/boards/delete` | 管理者権限でボードを削除（`X-Admin-Token` 必須） |

### WebSocket

| Endpoint | 説明 |
|---|---|
| `/ws?boardId={id}&accessToken={token}` | ボードへのWebSocket接続 |

WebSocketの接続時にSession Tokenを検証します．主なメッセージ種別は `draw_step`，`text`，`undo`，`clear` です．

## ディレクトリ構成

```text
.
├── .github/
│   └── workflows/
│       ├── frontend-test.yml      # フロントエンド単体テスト・ビルド
│       ├── go-test.yml            # バックエンドテスト
│       ├── e2e-test.yml           # Playwright E2Eテスト
│       └── deploy-frontend.yml    # GitHub Pagesデプロイ
├── .vscode/                       # VS Codeの推奨拡張機能・開発設定・デバッグ設定・起動タスク
├── backend/
│   ├── main.go                    # サーバー起動・ルーティング・Redis接続
│   ├── handlers.go                # ボード・招待関連API
│   ├── storage.go                 # Redisデータ・トークン・セッション管理
│   ├── websocket.go               # WebSocket・Pub/Sub・描画状態・Undo
│   ├── admin.go                   # 管理者API
│   ├── *_test.go                  # ユニットテスト・APIテスト
│   ├── *_integration_test.go      # Redisを使う統合テスト
│   ├── go.mod
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── components/            # ボード選択・描画・ヘッダー・ウェルカム画面・各種モーダル
│   │   │   └── ui/                # 共通UI（Button / IconButton / Input / Modal / Tooltip / HandDrawnIcons）
│   │   ├── hooks/                 # 描画・通信・状態管理などのカスタムフック
│   │   ├── styles/                # デザイントークン（tokens.css）・ボード選択スタイル
│   │   ├── types/                 # TypeScriptの型定義（whiteboard.ts）
│   │   ├── utils/                 # セッション管理・描画・要素更新ロジックと単体テスト
│   │   │   ├── appSession.ts      # GuestID・アクセストークン・公開ボード参加などのセッション処理
│   │   │   ├── canvasRenderer.ts
│   │   │   ├── canvasRenderer.test.ts
│   │   │   ├── whiteboardElements.ts
│   │   │   └── whiteboardElements.test.ts
│   │   ├── admin/                 # 管理者ページ
│   │   ├── App.tsx                # メインアプリケーション画面
│   │   ├── App.css                # アプリ全体のレイアウト・ヘッダー・サイドバー等のスタイル
│   │   ├── index.css              # グローバルスタイル・デザイントークン読み込み
│   │   ├── main.tsx               # エントリーポイント（?admin=1 で管理者ページを切替）
│   │   └── vite-env.d.ts          # Viteクライアント用の型参照
│   ├── .env.example
│   ├── vitest.config.ts
│   └── package.json
├── e2e/                           # Playwright E2Eテスト（tests/*.spec.ts，README.md）
├── docker-compose.yml             # 開発用Redis・テスト用Redis
├── go.work                        # Go Workspace設定
├── go.work.sum                    # Go Workspaceのチェックサム
├── render.yaml                    # Renderデプロイ設定
└── README.md
```

## ローカル開発環境

### 必要なもの

- Go 1.22
- Node.js / npm
- Docker Desktop（Redisの起動に使用）

### Redisの起動

リポジトリのルートディレクトリで実行します．

```bash
docker compose up -d redis
```

開発用Redisは `localhost:6379` で起動します．

### バックエンドの起動

```bash
cd backend
go mod download
go run .
```

デフォルトでは `localhost:8000` で起動します．Redisの接続先は環境変数で変更できます．

### フロントエンドの起動

```bash
cd frontend
npm install
```

接続先を変更する場合は，`frontend/.env.local` に `VITE_API_BASE_URL` と `VITE_WS_BASE_URL` を設定します（例: `VITE_API_BASE_URL=http://localhost:8000`，`VITE_WS_BASE_URL=ws://localhost:8000`）．未設定時は，表示中のページと同じホスト名の8000番ポートを接続先として使用します．

```bash
npm run dev
```

起動後，http://localhost:5173/SharedWhiteboard/ を開きます．

> **ローカル開発時の注意:** WebSocketサーバーは `ALLOWED_ORIGINS` が未設定の場合，`https://kuru99.github.io` のみを許可します．ローカル開発サーバーから接続する場合は，バックエンド起動時に `ALLOWED_ORIGINS=http://localhost:5173` のように許可するOriginを指定してください（カンマ区切りで複数指定可能，`*` は不可）．

## GitHub Actionsによるテスト

テストはGitHub Actions上で自動実行します．

### ワークフロー一覧

| Workflow | ファイル | 内容 |
|---|---|---|
| Frontend Build | `.github/workflows/frontend-test.yml` | Vitestによる単体テストとフロントエンドビルド |
| Go Tests | `.github/workflows/go-test.yml` | Redis 7サービスコンテナを利用したバックエンドテスト |
| E2E Tests | `.github/workflows/e2e-test.yml` | PlaywrightによるE2Eテスト |
| Deploy Frontend | `.github/workflows/deploy-frontend.yml` | GitHub Pagesへのフロントエンドデプロイ |

### フロントエンド単体テスト・ビルド

`.github/workflows/frontend-test.yml` では，Node.js 20をセットアップして依存関係をインストールした後，次の処理を実行します．

- `npm run test`: Vitestによる単体テストを実行（`whiteboardElements.ts` / `canvasRenderer.ts`）
- `npm run build`: TypeScriptの型チェックとViteビルドを実行

実行タイミングは次のとおりです．

- `dev` ブランチへのPush
- `main` ブランチを対象とするPull Request
- GitHub Actions画面からの手動実行（`workflow_dispatch`）

### バックエンドテスト

バックエンドのテストはGitHub Actions上で実行します．テスト実行時にGitHub-hosted runner（Ubuntu）上へRedis 7のサービスコンテナを起動するため，開発者のローカル環境にRedisを用意する必要はありません．

#### 実行タイミング

`.github/workflows/go-test.yml` で次のタイミングにテストを実行するよう設定しています．

- `dev` ブランチへのPush
- `main` ブランチを対象とするPull Request
- GitHub Actions画面からの手動実行（`workflow_dispatch`）

#### テスト内容

WorkflowではGo 1.22をセットアップし，Redis 7のサービスコンテナを起動して，次のコマンドですべてのテストを実行します．

```bash
go test -tags="api integration" -race -count=1 -cover ./...
```

- `api`: API関連のテストを実行
- `integration`: Redisを利用する統合テストを実行
- `-race`: データ競合を検出
- `-count=1`: キャッシュを使わず毎回テストを実行
- `-cover`: テストカバレッジを計測

テスト用RedisはWorkflow内で `localhost:6380` として公開され，`REDIS_TEST_ADDR` に接続先を設定します．テストはGitHub Actionsの実行環境内で完結し，Render上の本番Redisには接続しません．

### E2Eテスト

`.github/workflows/e2e-test.yml` でPlaywrightを用いたE2Eテストを実行する構成になっています．すべてのブランチへのPush，`main` を対象とするPull Request，手動実行（`workflow_dispatch`）で実行します．`e2e/tests/` には以下のテストファイルが含まれています（本節はテスト構成の説明であり，最新の実行結果を示すものではありません）．

- `board.spec.ts` / `board-selector.spec.ts`: ボード作成・切替・削除確認などの操作
- `drawing.spec.ts` / `pointer.spec.ts`: 描画操作およびポインター・パン操作
- `sync.spec.ts` / `restore.spec.ts` / `connection.spec.ts`: 同期・復元・接続状態
- `toolbar.spec.ts` / `resize.spec.ts` / `responsive.spec.ts`: ツールバー操作・リサイズ・レスポンシブ表示
- `modal.spec.ts`: 共通ModalおよびチュートリアルModalのフォーカストラップ・背景`inert`制御・Escapeキー・フォーカス復帰・削除処理中の二重送信防止

実行結果はリポジトリの [Actions](https://github.com/Kuru99/SharedWhiteboard/actions) から確認できます．各PushやPull Requestに対応するWorkflowを開くと，テスト結果と実行ログを確認できます．

ローカル環境での実行方法は [e2e/README.md](e2e/README.md) を参照してください．

## 環境変数

### バックエンド

| 変数 | 説明 | デフォルト |
|---|---|---|
| `PORT` | HTTPサーバーの待受ポート | `8000` |
| `REDIS_URL` | Redis接続URL．設定されている場合はこちらを優先 | 未設定 |
| `REDIS_HOST` | Redisホスト | `localhost` |
| `REDIS_PORT` | Redisポート | `6379` |
| `REDIS_PASSWORD` | Redisパスワード | 空 |
| `ALLOWED_ORIGINS` | WebSocket接続を許可するOrigin（カンマ区切り，`*` は不可） | 未設定時は `https://kuru99.github.io` のみ許可 |
| `ADMIN_TOKEN` | 管理者APIの認証トークン | 未設定 |

### フロントエンド

| 変数 | 説明 |
|---|---|
| `VITE_API_BASE_URL` | HTTP APIのベースURL |
| `VITE_WS_BASE_URL` | WebSocketのベースURL |

フロントエンドの環境変数はビルド成果物に含まれるため，秘密情報を設定しないでください．管理者トークンなどの秘密情報はバックエンド側で管理します．

## ライセンス

[MIT License](LICENSE)

## 作者

- [kuru99](https://github.com/Kuru99)
