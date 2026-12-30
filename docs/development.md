[docs の目次](README.md)

# 開発する人向けの情報

**このページでわかること**: ファイルの構成、API の一覧、登録やメールまわりの内部の決まりです。

テストは `npm test` で動きます。動作確認は Node.js 26 でしています。

## 構成

| 区分 | 使っているもの |
| --- | --- |
| フロントエンド | HTML / CSS / JavaScript（ビルド不要）、[FullCalendar](https://fullcalendar.io/) 6 |
| バックエンド | Node.js、Express、multer（画像アップロード）、nodemailer（メール送信） |
| データベース | SQLite（Node.js 組み込みの `node:sqlite`） |

```
server.js            API・画面ファイル・画像の配信
lib/db.js            データベースの初期化
lib/auth.js          登録・ログイン・パスワード再設定・退会
lib/guard.js         ログインの要否と、所有者の検査
lib/mailer.js        メール送信（SMTP またはコンソール出力）
lib/secrets.js       パスワードのハッシュ、トークンの生成
lib/cookies.js       Cookie の読み取り
lib/reactions.js     反応（スタンプ・コメント）と通知の API
lib/stamps.js        スタンプの ID と表示名
lib/appTitle.js      アプリの名前（APP_TITLE）
public/index.html    画面の骨組みとダイアログ
public/account.html  ログイン・登録・パスワード再設定の画面
public/account.js    ↑の動き
public/login.html    合言葉の入力画面
public/logout.html   ログアウトの確認画面
public/iruinai-ogp.png  共有時に表示される画像（OGP）
public/app.js        カレンダーと人の管理
public/reactions.js  反応欄・反応数・ベル・吹き出し・音
public/stamps/       スタンプ画像の置き場（なくても内蔵の絵で動く）
public/sounds/pop.wav  新着の音
scripts/make-pop-sound.js  ↑を作るスクリプト
scripts/service.js   常駐と自動起動（npm run service:*）
public/holidays.js   日本の祝日の計算
public/style.css     見た目
```

## API

`GET` は誰でも（合言葉を通れば）使えます。それ以外の `/api/*` は、ログインが必要です（`/api/auth/*` を除きます。未ログインは `401`）。他の人の在室・メモを操作すると `403` になります。機械からは、ログインの代わりに [API トークン](api-token.md)（`Authorization: Bearer`）を使えます。

| メソッド | パス | 内容 |
| --- | --- | --- |
| GET / POST | `/login` | 合言葉の入力（`ROOM_PASSWORD` 設定時のみ）。`next` に、合言葉のあとに戻るこのサイト内の場所を指定できる |
| GET | `/logout` | ログアウト（合言葉とログインの両方。`ROOM_PASSWORD` 設定時のみ）。`Sec-Fetch-Site` が `same-origin` か `none` のときだけ実行し、それ以外は確認画面を返す |
| POST | `/logout` | ログアウトを実行して `/login` へ（確認画面のボタンの送り先。`ROOM_PASSWORD` 設定時のみ。`Sec-Fetch-Site` が `same-origin` 以外のブラウザからの送信は実行せず、確認画面を返す） |
| GET | `/account`, `/reset` | ログイン・登録・パスワード再設定の画面（パスワード再設定のリンクは `/reset?token=…`） |
| GET | `/api/me` | ログイン中のユーザー（未ログインは `{ "user": null }`） |
| GET | `/api/docs` | AI やスクリプトに渡す API の仕様書（Markdown。`lib/api-doc.md`。`{BASE}` は `PUBLIC_URL` かアクセス先の URL になる）。API トークンだけで読める |
| POST | `/api/auth/signup` | 登録の申し込み（`email`, `password` だけ。人は、コードの確認のあとで選ぶ）。確認コードをメールで送り、申し込んだブラウザに Cookie `iruinai_signup`（`HttpOnly`・`SameSite=Lax`・`Path=/api/auth`・1時間）を渡す（メールの送信上限あり）。同じブラウザが同じメールをもう一度申し込んだときは、メールを送らず `{ "ok": true, "resumed": true }` を返す |
| POST | `/api/auth/verify` | 6桁コードの確認（`{ "code" }` だけ。確認待ちは Cookie `iruinai_signup` で決まり、メールやパスワードは送らない）。コードの間違いは5回までで、合っても登録は済まず（ユーザーも人も作られず、ログインもしない）、`{ "ok": true, "verified": true }` を返して、人の選択へ進ませる。Cookie がない・合う確認待ちがないときは `400`（「確認の手続きが見つかりません」） |
| POST | `/api/auth/complete` | 人を選んで登録を完了する（`{ "person_id" }` か `{ "new_name", "new_color" }`）。コードの確認が済んだブラウザだけが使える。成功するとユーザーと人を作ってログインし、Cookie は消える。人を選ばないまま30分たつと、手続きは消え、何も作られない |
| POST | `/api/auth/cancel` | 登録をやめる（本文なし）。このブラウザの確認待ちを消す |
| POST | `/api/auth/resend` | コードの再送（本文なし。確認待ちは Cookie で決まる。60秒に1回、1つの登録につき3回まで。間違いの回数は戻らない。メールの送信上限あり） |
| GET | `/api/auth/pending` | このブラウザの確認待ち。あれば `{ "pending": { "email", "expires_at", "resend_available_at", "locked", "verified" } }`（時刻は UNIX ミリ秒）、なければ（Cookie がないときも）`{ "pending": null }`。ページを開き直したときに、コード入力の画面（確認済みなら人の選択）へ戻るために使う |
| POST | `/api/auth/login` | ログイン（`email`, `password`） |
| POST | `/api/auth/logout` | ログアウト |
| POST | `/api/auth/forgot` | パスワード再設定のメールを送る（登録の有無にかかわらず同じ応答。メールの送信上限あり） |
| POST | `/api/auth/reset` | 新しいパスワードを設定（`token`, `password`） |
| POST | `/api/me/withdraw` | 退会（`password`）。人・在室・メモ・アカウントを削除。パスワードを5回続けて間違えると、そのアカウントは1分間（正しいパスワードでも）退会できません（`429`） |
| GET | `/api/me/token` | API トークンの状態（`{ "token": null }` か `{ "token": { "created_at", "last_used_at", "expires_at" } }`。本体は返さない）。Cookie のログインだけ |
| POST | `/api/me/token` | API トークンの発行・作り直し（`password`）。`{ "token", "expires_at" }` を返す。本体が見えるのはこの応答だけで、古いトークンは使えなくなる。パスワードを5回続けて間違えると1分間（正しくても）発行できません（`429`）。Cookie のログインだけ |
| DELETE | `/api/me/token` | API トークンを無効にする。Cookie のログインだけ |
| GET | `/api/people` | 人の一覧（`claimed` は、アカウントと紐付け済みなら `1`） |
| PUT | `/api/people/:id` | 人を更新（本人のみ。`removeIcon=1` で画像を外す）。画像は2MBまで（超えると `400`）。アップロードの内容が壊れているときも `400` |
| GET | `/api/stays?start=&end=` | 期間内の在室一覧 |
| POST | `/api/stays` | 在室を1件追加 |
| POST | `/api/stays/batch` | 同じ時間で複数日に追加（`person_id`, `dates`, `startTime`, `endTime`, `note`） |
| PUT | `/api/stays/:id` | 在室を更新 |
| DELETE | `/api/stays/:id` | 在室を削除 |
| GET | `/api/memos?start=&end=` | 期間内のメモ一覧 |
| POST | `/api/memos/batch` | メモを追加（`person_id`（部屋は `null`）, `title`, `all_day`, `items: [{start, end}]`） |
| PUT | `/api/memos/:id` | メモを更新 |
| DELETE | `/api/memos/:id` | メモを削除 |
| GET | `/api/reactions/summary?from=&to=` | 期間内の予定・メモごとの反応の要約（スタンプの数、自分が付けたもの、コメント数）。反応のないものは含まない |
| GET | `/api/reactions/:type/:id` | 1つの予定（`stay`）かメモ（`memo`）の反応を古い順に |
| POST | `/api/reactions` | 反応を付ける（`type`, `id` と、`stamp` または `body`）。自分の予定・メモには付けられない（`400`）。1人が1分に30回まで（追加と削除の合計。超えると `429`） |
| DELETE | `/api/reactions/:id` | 反応を消す（した本人だけ。それ以外は `403`） |
| GET | `/api/notifications` | 自分の予定・メモへの、他の人の反応（新しい順に50件）と未読数。ログインが必要 |
| POST | `/api/notifications/seen` | 既読にする |

メモの日時は、終日なら `YYYY-MM-DD`（`end` は最終日の翌日）、時間指定なら `YYYY-MM-DDTHH:MM:SS` です。

API を足したときは、AI に渡す仕様書の `lib/api-doc.md` にも書いてください（書き忘れるとテストが落ちます）。

## 合言葉とログアウト

- 合言葉の前に開いたページ（`/account`、メールのパスワード再設定のリンク `/reset?token=…` など）は、合言葉を入力したあとにそのページへ戻ります（`/login?next=…`）。戻れるのはこのサイトの中のページだけで、外部のサイトや `/login`・`/logout` を指す値は無視して `/` へ進みます
- API トークン（`Authorization: Bearer`）を付けた `/api/*` の要求は、合言葉なしで通ります（[APIトークン](api-token.md)を参照）。画面は通りません
- `/logout` は、合言葉とログインの両方をログアウトします。アドレス欄やブックマークから開いたとき、またはこのサイト（同じオリジン）のリンクから開いたときは、すぐにログアウトします。他のサイトのリンクなどから開かれたとき（`Sec-Fetch-Site` が `cross-site`・`same-site`、または付いていないとき）は、勝手にログアウトさせられないよう「ログアウトしますか？」の確認画面を出し、ボタンを押すと `POST /logout` でログアウトします

## 登録の確認コード

- 登録の総当たり対策は、確認待ちの登録ごとに数えます（IP ごとではありません）。コードの間違いは5回まで（再送しても戻りません）、再送は3回まで、再送の間隔は60秒、コードの有効期間は10分です。IP ごとに数えるのは、合言葉とログインの失敗と、メールを送る要求の回数です。退会のパスワードの間違いは、アカウントごとに数えます（5回続けて間違えると1分間、正しいパスワードでも退会できません。成功しても回数は戻りません）。
- 登録の確認コードは、登録の申し込みを送ったブラウザでしか入力できません。申し込むと、そのブラウザに Cookie `iruinai_signup`（`HttpOnly`・`SameSite=Lax`・`Path=/api/auth`、有効期間1時間）が渡され、確認コードの画面は、その Cookie に結び付いた手続きだけを確認します（コードの有効期間は10分）。他の人が自分のパスワードであなたのメールアドレスを登録し、届いたコードをあなたに入力させて、その人がパスワードを知っているアカウントに入らせる、という乗っ取りを防ぐためです。あなたのブラウザにはその Cookie がないので、コードが合っていても確認できません。
  - 別の端末や別のブラウザに切り替えたり、Cookie を消したりした場合は、確認できません。同じメールアドレスの確認待ちは、他のブラウザからは上書きも確認もできないので、10分ほど待ってから申し込み直してください。
  - 同じブラウザで、同じメールアドレスをもう一度申し込んだ場合（戻るボタンや再読み込みなど）は、メールを送り直さずにコード入力の画面に戻ります。このとき、申し込みの内容（パスワードなど）は最初のままです。コードを送り直したいときは「コードを再送する」を使います。

## メールの送信上限

- メールを送る要求（`/api/auth/signup`・`/api/auth/resend`・`/api/auth/forgot`）には、メールの送りすぎを防ぐ上限があります。同じ IP から1時間に10回、全体で1時間に100回までで（回数は要求の数です）、超えると `429`（「送信の回数が多すぎます。しばらくしてからやり直してください」）を返し、メールは送りません。
  - 数えるのは、メールを送るところまで進んだ要求だけです（入力の誤りや、登録済み・確認待ちなどで送らずに終わる要求は数えません）。`/api/auth/forgot` は、登録の有無が分からないよう、書式が正しい要求を宛先が登録済みかどうかにかかわらずすべて数え、上限を超えたら誰に対しても同じ `429` を返します。
  - IP ごとの上限は IP ごとに数えるので、1つの IP が使い切っても、別の IP は影響を受けません。全体の上限（1時間に100回）を使い切るには、複数の IP が要ります。使い切られると、その後最大1時間は、他の人の登録やパスワード再設定のメールも送られません。リバースプロキシの後ろで `trust proxy` を設定していないときは、全員が1つの IP として数えられるので、全員で1時間に10回を分け合います。上限は `MAIL_IP_LIMIT` と `MAIL_GLOBAL_LIMIT` で変えられます。数えるのはサーバーのメモリ上です（再起動すると 0 に戻ります）。

## APIトークン

使い方は [APIトークン](api-token.md)にあります。

- 発行・作り直したときは、アカウントのメールアドレスに通知が届きます（トークン本体は書きません。無効にしたときは届きません）。1ユーザー1分に1通までで、メールの送信上限（`MAIL_IP_LIMIT`・`MAIL_GLOBAL_LIMIT`）にも数えます。上限を超えると通知だけ送られず、発行はできます。SMTP を設定していないときは、コンソールに出ます。
- DB にはトークンの SHA-256 だけを置きます。パスワードの再設定と退会でも、トークンは無効になります。ログアウトでは無効になりません。

## データの扱い

- パスワードはハッシュ（scrypt）で保存され、元の文字列は残りません。ログイン情報（`users`, `sessions` など）も `data/app.db` に入ります。
- 人の画像を変えても、元に戻せるように古い画像はすぐには消しません。どの人にも使われていない画像（変更前の画像や、退会した人の画像）は、次に起動したときにまとめて削除します。
- 起動時に、大きいままのアイコン画像を自動で 144px の WebP に縮小します（変換済みは何もしません）。縮小に使う `sharp` が入っていない環境ではスキップし、元の画像のまま動きます。
- 人は登録のときにだけ作ります。誰にも紐付けられていない既存の人は、紐付けられるまで誰も編集できません（紐付けの解除はできません）。
- 祝日は現行の祝日法をもとに計算しています。法改正や特例の年には `public/holidays.js` の修正が必要です。

## 次に読む

[目次に戻る](README.md)
