# リクエスト曲投稿サイト (Cloudflare Pages + Functions + D1)

## ディレクトリ構成

- `public/request.html`: 投稿ページ
- `public/player.html`: 再生ページ
- `public/assets/*`: フロントエンドJS/CSS
- `functions/api/*`: Pages Functions API
- `functions/lib/*`: 共通ユーティリティ
- `migrations/0001_init.sql`: 初期D1スキーマ
- `wrangler.toml`: Cloudflare設定

## セットアップ

```bash
npm install
```

1. CloudflareでD1作成
```bash
wrangler d1 create request_music
```
2. 出力された `database_id` を `wrangler.toml` に反映
3. マイグレーション
```bash
npm run db:migrate
npm run db:migrate:playback
npm run db:migrate:pause
npm run db:migrate:playing
npm run db:migrate:queue
```

### ローカル開発
```bash
npm run db:migrate:local
npm run db:migrate:playback:local
npm run dev
```

- 投稿ページ: `http://localhost:8788/request.html`
- 再生ページ: `http://localhost:8788/player.html`

## API

- `POST /api/request`: 投稿
- `GET /api/requests?unplayedOnly=1`: 投稿一覧 + 統計
- `GET /api/random-song`: 再生キューの先頭曲（レガシー。選曲は事前に決めた再生順どおり）
- `GET /api/playback-state`: 全デバイス共通の現在再生状態
- `POST /api/playback-next`: 現在曲を再生済みにして次曲を全デバイスへ配信
- `POST /api/playback-duration`: YouTubeから取得した曲の長さを共有状態へ反映（最大5分）
- `POST /api/playback-pause`: 動画が手動で止められたことを共有状態へ反映し、全デバイスのカウントダウンを凍結
- `POST /api/playback-resume`: 一時停止の再開を共有状態へ反映し、止まっていた分だけ開始時刻をずらす
- `POST /api/playback-heartbeat`: 再生中デバイスの生存通知（実際に動画を再生中かどうかも含む）
- `POST /api/playback-leave`: 再生をやめたデバイスの離脱通知
- `POST /api/song-played`: 再生済み更新
- `GET /api/history`: 再生履歴
- `POST /api/admin-reset`: 管理用リセット (`x-admin-key` 必須)
- `POST /api/admin/login` / `POST /api/admin/logout` / `GET /api/admin/session`: 管理者ログイン（パスワードは `ADMIN_KEY`）
- `GET /api/admin/queue` / `POST /api/admin/queue`: 再生順の取得と調整（管理者ログイン必須）
- `PUT /api/requests/:id` / `DELETE /api/requests/:id`: 曲の編集・削除（管理者ログイン必須）

## 再生ページの同期設計

再生ページはD1の `playback_state` を共有状態として使います。
どれかのデバイスで再生開始または「次へ進む」が実行されると、サーバー側の現在曲・開始時刻・残り時間が更新され、他のデバイスは `GET /api/playback-state` の定期取得で同じ曲と再生位置に追従します。再生中の各デバイスはheartbeatを送り、全デバイスが離脱または一定時間heartbeat未送信になると共有再生状態は停止します。

カウントダウンの基準はサーバーが返す絶対的な終了時刻（`ends_at`）とサーバー時刻（`server_now`）です。各デバイスは同期のたびに「サーバーの終了時刻 − サーバー時刻」を自分の時計へ写して期限を求め直すため、同期を繰り返しても誤差が積み重ならず、タイマーが少しずつズレていくことはありません（以前は小数以下を切り捨てた残り秒を同期のたびに数え直していたため、誤差が一方向に蓄積していました）。

どれかのデバイスで動画が手動で一時停止・停止されると、その位置で共有状態が `paused` になり、全デバイスで動画とカウントダウンが止まります。再開すると止まっていた時間の分だけ `started_at` が後ろへずれるので、全デバイスが同じ位置・同じ残り時間から一緒に再開します。一時停止にはマイグレーション `0003_playback_pause.sql`（`npm run db:migrate:pause`）を使いますが、未適用でもAPI側が不足カラムを自動で追加します。

「再生済み」になるのは、曲が最後まで流れ終わったとき（と、再生中に明示的にスキップしたとき）だけです。各デバイスはheartbeatで「実際に動画を再生中か」も送ります（マイグレーション `0004_playback_playing_clients.sql`、`npm run db:migrate:playing`、未適用でも自動でカラム追加）。全デバイスで再生されていない状態が10秒続くと（全デバイスが離脱した場合も含む）、サーバー側でその曲をリセットします。共有状態は曲なしの `stopped` に戻り、次に再生を開始すると新しい曲が選ばれます。途中でリセットされた曲は「再生済み」にはなりません。手動で一時停止した場合はリセットされず、その位置で保持されます。

既知の制限：リセットが発動するのは「誰も再生していない」状態が10秒続いた時点なので、その時点で曲の残り時間が10秒を切っていると、リセットより先にタイマー側の終了処理が走り、誰も聴いていなくても「再生済み」になる場合があります。発生条件が限られるため、現状では許容しています。

## 再生順（キュー）の設計

流れる順番は、その場で抽選するのではなく事前に決まっています。未再生曲はすべて再生キューに入っていて、曲が終わるとキューの先頭から順に再生されます。

- 新しい曲が投稿されるたび、固定されていない曲の並びが公平性の重み（下記）でシャッフルし直されます。投稿した曲もそのシャッフルに含まれます。
- 管理画面の「次に流す」は割り込み予約です。予約した曲はキューの先頭ブロックに入り、複数予約した場合は予約した順（FIFO）に流れます。シャッフルでは動きません。
- 管理画面の ↑ / ↓ で手動調整した曲は「固定」され、シャッフルでは動きません。「解除」で通常のランダム枠に戻ります。
- 今日すでに曲が流れた生徒の残りの曲は、シャッフルのときと曲が終わった直後に、固定されていない曲の中で自動的に後ろへ回されます。同じ生徒の曲が同じ日に続けて流れることは基本ありません。ただし割り込み予約・手動固定した曲は優先され、残りが今日流れた生徒の曲だけの場合は止まらずにそのまま流れます。
- 再生中の曲はキューの選択対象から外れ、管理画面では「再生中」として別に表示されます。
- 誰も再生していなくてリセットされた曲は再生済みにならず、キューに残ります。その曲がキュー先頭にいれば、次に再生を開始したときに再び選ばれることがあります。

シャッフルの重みは次の要素を掛け合わせたものです（投稿が少ない人・今日まだ流れていない人・直近で流れていない人の曲が前に来やすくなります）。

- `base = 1 / 投稿者の総投稿数`
- `todayFactor = 1 / (1 + 今日の再生回数 * 1.2)`
- `recentFactor = max(0.15, 1 - 直近履歴ペナルティ * 0.35)`
- `replayFactor = 1 / (1 + play_count * 0.5)`

`weight = base * todayFactor * recentFactor * replayFactor`

キュー用のカラムはマイグレーション `0005_playback_queue.sql`（`npm run db:migrate:queue`）で追加できますが、未適用でもAPI側が自動で追加します。

## 管理者パスワード

管理画面（`/manage/`）は、パスワードを知っている管理者だけが入れます。パスワードは環境変数 `ADMIN_KEY` です。

1. Cloudflare Pages のプロジェクト設定で、環境変数（シークレット推奨）`ADMIN_KEY` に管理者パスワードを設定する
2. デプロイし直す（環境変数の変更は再デプロイで反映されます）

`ADMIN_KEY` が未設定の間は、管理画面と管理系APIは使えません（fail-closed）。投稿ページと再生ページはパスワードなしで今まで通り使えます。ログイン失敗は同一IPで10分間に10回までで、それを超えるとしばらくログインできません。`ADMIN_KEY` を変更すると、ログイン済みのセッションはすべて無効になります。

## セキュリティ実装

- 入力値のサニタイズ
- YouTube URL形式検証 + 動画ID抽出保存
- D1 prepared statementでSQLインジェクション対策
- CSP / `X-Content-Type-Options` / `X-Frame-Options` 付与
- 簡易レート制限（同一学籍番号 or IP を30秒制限）

## デプロイ

```bash
npm run deploy
```

Cloudflare Pages プロジェクトを本リポジトリに接続し、Functions + D1 binding を有効にしてください。
