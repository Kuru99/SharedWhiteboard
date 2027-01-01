# シェアホワ

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

**シェアホワ** は、Go と React(TypeScript) で実装されたリアルタイム共有ホワイトボードアプリです。URLを共有するだけで使えます。
複数ユーザーが同じボード上で同時に描画・操作でき、WebSocket と Redis Pub/Sub による低遅延同期を備えています。

※Renderの無料分でしか動かないので注意（無料分を使い切るとボードの作成に失敗する）

公開サイト: https://kuru99.github.io/SharedWhiteboard/

---

## 使用技術

| 分類 | 技術 |
|---|---|
| フロントエンド | React、TypeScript、Vite |
| バックエンド | Go |
| リアルタイム通信 | WebSocket |
| データベース | Redis |
| 開発・実行環境 | Docker、Docker Compose |
| フロントエンドの公開先 | GitHub Pages |
| バックエンドの公開先 | Render |

## 特徴

- リアルタイム描画共有
- WebSocket ベースの双方向通信
- Redis Pub/Sub によるクラスタ構成対応
- デスクトップ/スマホのタッチ操作に対応
- Vite + React + TypeScript による高速 UI
- Dockerを利用したGoバックエンドのコンテナ化
- パブリックとプライベートのホワイトボードの作成
- 基本的にボードは作成者のみ削除可能

## 管理者機能

- 管理者向けのページから、ボードの一覧確認や削除を行えます。通常の利用では使用しない、管理用の機能です。

## ライセンス

MIT License

---

## ローカル開発環境

本番環境とは独立して、ローカルの Redis・Go バックエンド・フロントエンドを起動します。`frontend/.env.local` は API と WebSocket の接続先を localhost に設定し、Git の追跡対象外です。既存の `frontend/.env` は変更しません。

### ターミナル1：Redis

リポジトリのルートで実行します。

```powershell
docker compose up -d redis
docker compose exec redis redis-cli ping
```

`PONG` が返れば、ローカル Redis（`localhost:6379`）に接続できています。

### ターミナル2：Go バックエンド

リポジトリのルートで実行します。`REDIS_URL` は必ず解除して、バックエンドがローカル Redis を使うようにします。

```powershell
cd backend
$env:PORT = "8000"
$env:REDIS_HOST = "127.0.0.1"
$env:REDIS_PORT = "6379"
Remove-Item Env:REDIS_URL -ErrorAction SilentlyContinue
go run .
```

### ターミナル3：フロントエンド

リポジトリのルートで実行します。`.env.local` を使い、プロセス環境変数が設定済みの場合も接続先を localhost に固定します。`127.0.0.1` のみで待ち受けます。

```powershell
cd frontend
$env:VITE_API_BASE_URL = "http://localhost:8000"
$env:VITE_WS_BASE_URL = "ws://localhost:8000"
npm run dev -- --host 127.0.0.1
```

ブラウザで <http://localhost:5173/SharedWhiteboard/> を開きます。Vite の base 設定 `/SharedWhiteboard/` に対応した URL です。

---

## 👤 作者

- **kuru99**
