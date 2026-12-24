# くまもと交通安全ポータル｜自転車危険マップ（GAS 版）

熊本市の自転車の危険箇所を地図に投稿・共有し、交通ルールをクイズで学べるWebアプリです。
Google Apps Script（GAS）の Webアプリとして動きます。

## ファイル構成

```
kumamoto-app/
├─ Code.gs       サーバー側（ピン・アンケートの保存、◯✕ゲームの問題データ）
├─ index.html    画面（HTML）。style / script を include で読み込む
├─ style.html    デザイン（CSS）
├─ script.html   画面の動き（JavaScript）。四択クイズの問題データ QUIZ_BANK もここ
└─ README.md     この説明書
```

## 使い方（GAS に反映する）

1. Googleスプレッドシートを開き、「拡張機能 > Apps Script」を開く
2. `Code.gs` の中身を、エディタの `コード.gs` に貼り付ける
3. 「＋ > HTML」で `index` / `style` / `script` の3ファイルを作り、それぞれの中身を貼り付ける
   （ファイル名に `.html` は付けない）
4. 初回だけ、関数 `setup` を選んで実行し、権限を承認する（`pins` と `survey` シートが作られます）
5. 「デプロイ > 新しいデプロイ > ウェブアプリ」で公開する
   - 次のユーザーとして実行: 自分
   - アクセスできるユーザー: 全員
6. コードを直したら、「デプロイを管理 > 編集 > バージョン: 新しいバージョン」で更新する

## スプレッドシートのシート

- `pins`: 投稿されたピン。行を消すと、マップのピンも30秒ほどで消えます
- `survey`: アンケートの回答

列の内容は `Code.gs` の先頭のコメントを見てください。

## 問題データの場所

- 四択「クイズ」（5分野×15問）: `script.html` の `QUIZ_BANK`
- 「◯✕ゲーム」（3分野×10問）: `Code.gs` の `getQuizData()`

## エージェントスキル（Claude Code 用）

`.claude/skills/` に、Claude Code が作業時に読む手順書（スキル）を入れています。アプリの動作には関係しないので、GAS に貼り付ける必要はありません。

- [gamedev-skills/awesome-gamedev-agent-skills](https://github.com/gamedev-skills/awesome-gamedev-agent-skills)（83個、`rpg` を含む。コミット `2edd54a`、Apache-2.0）
- [MengTo/skills](https://github.com/MengTo/skills)（310個。コミット `e822e1e`、MIT）。容量を抑えるため、`demo/` フォルダとプレビュー用の画像・動画は省き、元の場所へのリンクを `SKILL.md` の末尾に書いています

ライセンスは `.claude/skill-licenses/` にあります。使わないスキルは、`.claude/skills/` の該当フォルダを消せば外せます。
