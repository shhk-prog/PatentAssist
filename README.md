# 特許調査アシスタント（PatentAssist）

特許出願前の **先行技術調査** を支援する macOS アプリです（Linux ではブラウザで動く版も使えます → [Linux で使う](#linux-で使う)）。
検索そのものは PLINES（Shareresearch）で本人が行い、その前後の作業をこのアプリが手伝います。

| ステップ | できること |
|---|---|
| ① 本願の入力・分析 | 自分の特許原稿（.docx / .pptx / .pdf / .txt / 貼り付け）から、AI が **発明の要旨・構成要件（A, B, C…）・検索概念と同義語・IPC/FI/Fターム候補** を抽出 |
| ② キーワード・検索式 | PLINES「高度な書誌・全文検索」の行にそのまま入れられる **検索式**（検索項目／キーワード／検索方式／近傍距離）と **論理式案** を提案。ヒット件数を入れると件数に合わせて調整 |
| ②→③ 自動検索・取り込み | 社内ネットワーク上で、アプリ内のウインドウに特許DB（Shareresearch 系の検索システム）を開き、②の検索式を **自動で入力・検索** し、ヒット件数を読み取って、**CSV保存の結果を③に自動で取り込み** |
| ③ 文献の取込・振り分け | ダウンロードした **一覧印刷PDF・公報PDF・CSV**（Word / PowerPoint も可）を読み込み、1件ずつに分割。AI が **ほぼ同じ／部分的に関係あり／関係なし** に振り分け、共通点・差異を記録（手動で変更可） |
| ④ 差異のまとめ | 構成要件ごとの **対比表（○△×）**。どの文献にも ○ がない要件を強調表示。AI による総合所見（最も近い文献・本願だけの特徴・補強ポイント） |
| ⑤ 権利範囲 | **狙いたい権利範囲** を最も広い段階から最も狭い段階まで（レベル1, 2, 2.5, 3…）整理し、各段階を選ぶ **理由**（どの先行文献と何で区別できるか）、抵触リスク、権利化の見込み、請求項の例を提示。スライド用の **画像（PNG）** で保存可 |
| ⑥ 知財評価 | 社内の知財の **判断基準**（Git に入れないローカルファイル）に従って、**ランク（A〜D）**・権利内容の点数・**構成要件ごとの侵害立証容易性**・他社の回避策を評価し、既存特許を踏まえた **改善案** を提示。判断基準はヘッダーの「判断基準」ボタンからいつでも閲覧可 |
| ⑦ 報告書 | 社内様式「特許検索結果」の形で **Word(.docx)** 出力（権利範囲の表も含む）。判定一覧の CSV、Markdown も出力可 |

![振り分け画面](docs/screenshot-docs.png)

---

## 目次

1. [動作環境](#1-動作環境)
2. [セットアップ](#2-セットアップ)
   - [2-1. 開発ツールを入れる](#2-1-開発ツールcommand-line-toolsを入れる)
   - [2-2. このリポジトリを取得する](#2-2-このリポジトリを取得する)
   - [2-3. ビルドしてインストールする](#2-3-ビルドしてインストールする)
   - [2-4. AI を設定する](#2-4-ai-を設定する)
3. [使い方](#3-使い方)
4. [データの保存場所・バックアップ・アンインストール](#4-データの保存場所バックアップアンインストール)
5. [トラブルシューティング](#5-トラブルシューティング)
6. [フォルダ構成と開発メモ](#6-フォルダ構成と開発メモ)
7. [GitHub に上げる・更新する](#7-github-に上げる更新する)
8. [注意事項](#8-注意事項)

---

## 1. 動作環境

- macOS 12 (Monterey) 以降（Apple シリコン / Intel どちらも可）
- Xcode Command Line Tools（ビルド時のみ必要。Xcode 本体は不要）
- インターネット接続（AI 機能と、初回ビルド時のライブラリ取得に使用）
- AI 機能を使う場合は次のどちらか
  - **Claude Code**（Claude の有料プランでログイン）… おすすめ
  - **Anthropic API キー**（従量課金）

---

## 2. セットアップ

### 2-1. 開発ツール（Command Line Tools）を入れる

ターミナル（「アプリケーション」→「ユーティリティ」→「ターミナル」）を開き、次を実行します。

```bash
swiftc --version
```

- `Apple Swift version …` と表示されれば **入っています。2-2 へ。**
- 表示されない・エラーになる場合は次を実行し、出てくるダイアログで「インストール」を押します（10〜20分）。

```bash
xcode-select --install
```

> **⚠ 以前から入っている場合の注意**
> アップデートが途中で止まっていると、ビルド時に
> `this SDK is not supported by the compiler` や `redefinition of module 'SwiftBridging'` というエラーになります。
> その場合は一度削除して入れ直してください（パスワードは入力しても表示されません）。
>
> ```bash
> sudo rm -rf /Library/Developer/CommandLineTools
> xcode-select --install
> ```

### 2-2. このリポジトリを取得する

```bash
cd ~/Documents            # 置きたい場所（どこでも可）
git clone https://github.com/<あなたのユーザー名>/patent-assist.git
cd patent-assist
```

> ZIP でダウンロードした場合は展開したフォルダに `cd` してください。

### 2-3. ビルドしてインストールする

```bash
./build.sh install
```

- 成功すると `/Applications/特許調査アシスタント.app` ができて起動します。以後は Launchpad や Spotlight から起動できます。
- `install` を付けずに `./build.sh` とすると、`build/` の中にアプリを作るだけです（/Applications は変更しません）。
- `permission denied` と出たら `chmod +x build.sh scripts/assemble.sh` を実行してから再実行してください。

ビルドスクリプトがしていること:

1. `app/Sources/main.swift` を `swiftc` でコンパイル（使える SDK を自動で探します）
2. `web/src/` の画面ファイルを 1 枚の `index.html` にまとめてアプリに同梱
3. PDF・Word 処理用ライブラリ（pdf.js, JSZip）をダウンロードして同梱（失敗しても起動時にネットから読み込みます）
4. アイコン作成、ローカル用の署名

### 2-4. AI を設定する

アプリ右上の **「AI設定」** を開き、どちらかを選んで「保存」→「接続テスト」で「成功」と出れば完了です。

#### 方法A：Claude Code を使う（おすすめ）

Claude の有料プラン（Pro / Max など）のアカウントで動きます。API キーは不要で、ご自身のプランの利用枠を使います。

1. Claude Code をインストール（どちらか）
   ```bash
   curl -fsSL https://claude.ai/install.sh | bash
   # または Homebrew:  brew install --cask claude-code
   ```
2. **ターミナルを開き直して**ログイン（初回のみ。ブラウザが開くのでログインします）
   ```bash
   claude --version   # バージョンが出ればOK
   claude             # 起動するとログインを求められる。ログイン後 /exit で終了
   ```
3. アプリの「AI設定」で **Claude Code** を選択 →「保存」→「接続テスト」

- アプリは `~/.local/bin/claude`, `~/.claude/local/claude`, `/opt/homebrew/bin/claude`, `/usr/local/bin/claude`、およびログインシェルの PATH から自動で探します。
- 見つからない場合は、ターミナルで `which claude` を実行し、表示されたパスを「パスを手動指定」に入れてください。
- 公式ドキュメント: https://code.claude.com/docs/en/overview

#### 方法B：Anthropic API キーを使う

1. https://platform.claude.com/ でアカウントを作成し、API キー（`sk-ant-…`）を発行
2. アプリの「AI設定」で **Anthropic APIキー** を選び、キーを貼り付けて「保存」
3. 「接続テスト」

- キーは Mac の **キーチェーン** に保存され、リポジトリやファイルには書き出されません。
- モデル名（既定: 速い `claude-haiku-5-5` ／標準 `claude-sonnet-5-5` ／高精度 `claude-opus-5-5`）は設定画面で変更できます。
- 従量課金です。料金は Anthropic Console で確認してください。

---

## Linux で使う

Linux では、アプリの画面をブラウザで開いて使います（小さなローカルサーバを起動します）。
機能は macOS 版と同じですが、**特許DBの自動検索・取り込み（②→③）は macOS 版のみ** です（Linux では表示されません）。

**必要なもの**：Python 3.8 以降（標準ライブラリのみ）、curl、Web ブラウザ。AI を使う場合は Claude Code または Anthropic API キー（[2-4](#2-4-ai-を設定する) と同じ）

```bash
git clone https://github.com/shhk-prog/PatentAssist.git
cd PatentAssist
./linux/run.sh
```

- ブラウザで `http://127.0.0.1:8765/` が開きます。終了はターミナルで `Ctrl+C`
- ポートを変える：`PATENT_ASSIST_PORT=9000 ./linux/run.sh`
- ブラウザを自動で開かない：`PATENT_ASSIST_NO_BROWSER=1 ./linux/run.sh`
- サーバは自分の PC（127.0.0.1）からしか接続できません

**データの保存場所（Linux）**

| 内容 | 場所 |
|---|---|
| 作業中のデータ | ブラウザ内（IndexedDB）。ブラウザのデータを消すと消えるので、案件ごとに「プロジェクト保存」で書き出してください |
| AI 設定・API キー | `~/.config/patent-assist/settings.json`（本人だけが読める権限で保存。API キーは暗号化されずに保存されます） |
| 保存したファイル（Word・画像など） | ブラウザのダウンロードフォルダ |

---

## 3. 使い方

### ① 本願の入力・分析
1. 「発明の名称」を入力
2. 原稿を貼り付けるか「ファイルから読込」で .docx / .pptx / .pdf / .txt / .md を選択
3. **「AIで分析」** → 要旨・構成要件・検索概念・分類候補が出ます（数十秒〜1分程度）
   - 内容はすべて編集できます。**構成要件は④の対比表の軸**になるので、粒度を確認してください。
   - AI を使わない場合は「頻出語を抽出」で簡易的なキーワードを出せます。

### ② キーワード・検索式
1. 表の各行を PLINES の「高度な書誌・全文検索」の行に入力（キーワード欄の「コピー」が便利）
2. 「検索論理式」欄に論理式案を入力（`*`=AND, `+`=OR, `-`=NOT）
3. PLINES で表示されたヒット件数を表の「ヒット件数」に入力
4. 件数が多すぎる／少なすぎる場合は、コメントを書いて **「件数を踏まえて調整」**
   - 目安は **1 式あたり 50〜300 件**（全件を目視できる量）

### 特許DBで自動検索・取り込み（社内ネットワーク上）
②の画面の下にある「〇〇で検索・取り込み（自動）」で、検索と文献の取り込みを自動化できます。

1. **初回のみ**：「接続先の設定」で、検索システムの **ログイン画面のURL** と **表示名**（例：プリンセス）を入れて「保存」
   - URL はローカルの設定にだけ保存され、プロジェクト保存ファイルや Git には入りません
2. **① 開く・ログイン**：アプリ内に検索システムのウインドウが開きます。**ご自身でログイン**してください（パスワードはアプリに保存しません。ログイン状態はしばらく保持されます）
3. **② 検索を実行**：「使う論理式」を選んで押すと、②の表の検索項目・キーワード・検索方式・論理式を「高度な書誌・全文検索」画面に入力し、「検索の開始」を押して、**ヒット件数を②の表に書き戻します**
   - 画面が開いていなければ、左メニューの「高度な書誌・全文検索」を自動で開きます
   - 足りない行は「行追加」で増やします。選択肢にない検索項目の行は空欄にして、ログに注意を出します
4. **③ 結果を取り込む**：「CSV保存」を押し、ダウンロードされたファイルを③に自動で取り込みます
   - 確認画面が出て自動で進まない場合は、DBのウインドウで「保存」等を押してください。手動でダウンロードしたファイルも自動で取り込まれます
5. **全自動（②→③）**：検索してヒット件数が「自動取り込みの上限」（既定 300 件）以下なら、そのまま取り込みまで行います。上限を超えたら止まるので、「件数を踏まえて調整」で絞り込んでください

**うまく動かないとき**：「接続診断」を押すと、画面の構造（ボタン名・入力欄の名前・選択肢など。**入力内容は含みません**）を `DB接続診断.json` に保存します。これをもとに操作の対象を調整できます（中身を確認してから共有してください）。

> 自動操作は、画面の見出し（「検索項目」「キーワード」「検索論理式」）やボタンの文字（「検索の開始」「CSV保存」「行追加」）を手がかりに行います。検索システムの画面が変わると動かなくなることがあります。操作は `web/src/princess-agent.js` にまとまっています。
> 社内システムの自動操作やデータの外部送信（AI 機能）が、所属組織や DB 提供元の利用規約で認められているか確認してから使ってください。

### PLINES からの手動ダウンロード
- 一覧表示 → 印刷・PDF 出力（1 ページに複数件のレイアウトでも可）
- または「CSV保存」（要約を全文取れる場合があり、精度が上がります）
- 公報 PDF を個別に保存したものも読み込めます

### ③ 文献の取込・振り分け
1. ダウンロードしたファイル（複数可）を枠にドラッグ＆ドロップ
   - 同じ公報番号は自動で 1 件にまとめます（一覧PDF＋CSV＋公報PDF を重ねて読み込むと情報が増えます）
2. **「AIで振り分け」**（8 件ずつ判定。途中で「中止」可。未判定分だけ再実行できます）
3. 各文献をクリックすると、構成要件ごとの ○△×・共通点・差異・要約を表示
   - 振り分けはボタンで手動変更でき、「担当者メモ」は報告書・まとめに反映されます
   - 「キーワード一致順」で並べると、AI を使わずに簡易スコアで確認できます

### ④ 差異のまとめ
- 関係のある文献と本願の構成要件の対比表（○=開示 △=類似 ×=なし）
- **緑の行＝どの文献にも明確に開示されていない要件**（新規性・進歩性を主張しやすい点の候補）
- **「AIで所見をまとめる」** で、最も近い文献、本願だけの特徴、注意点、請求項で強調すべき点を整理

### ⑤ 権利範囲
1. **「AIで権利範囲を提案」**（④の振り分け・所見が済んでいるほど、理由が具体的になります）
   - 必要なら「AIへの追加指示」に、段階の分け方の希望を書いてから実行します（例：用途の限定は最後の段階にまとめる）
2. 図（スライド用）に、広い順の段階が表示されます。**水色＝狙いたい段階**
3. 「段階ごとの内容と理由」で、名前・1文の説明・理由・関連文献・抵触リスク・権利化の見込み・請求項の例を編集できます（↑↓で並べ替え、「狙う」で水色に）
4. **「画像で保存（図のみ）」** はスライドにそのまま貼れる図、**「画像で保存（理由つき）」** は各段階の理由も入った図です。「テキストをコピー」でメモ用の文章も出せます
5. 「出願の組み立て方」に、主請求項・従属請求項をどの段階にするかの案が入ります

### ⑥ 知財評価（ランク・侵害立証容易性・改善案）

> 判断基準のファイルは社内資料をもとに各自で用意し、**Git には入れません**（`.gitignore` で `private/` を除外済み）。

**判断基準の置き方（どちらか）**

- **A. ビルド時に同梱**：リポジトリ内に次の2つを置いて `./build.sh install`（Linux 版は `./linux/run.sh`）
  ```
  private/guidelines/criteria.json   ← 判断基準（下の形式）
  private/guidelines/guideline.pdf   ← 元の資料（閲覧用・任意）
  ```
- **B. アプリから読み込む**（macOS）：ヘッダーの「判断基準」→「ファイルを読み込む」で 2 つを選ぶ。`~/Library/Application Support/PatentAssist/guidelines/` に保存され、A より優先されます

**使い方**

1. ヘッダーの **「判断基準」** でいつでも基準を確認できます（ランク表、評価項目と配点、侵害立証のアプローチなど。「p.11」などを押すと元の PDF のそのページが開きます）
2. ⑥の **「AIで評価する」**：①〜⑤の内容（構成要件・振り分け結果・権利範囲）を判断基準と一緒に AI に渡し、次を出します
   - 権利内容の各項目の点数と理由、市場性（A〜D）と理由 → **総合ランク**（ランク表で計算）
   - 構成要件ごとの侵害立証容易性（容易／やや困難／困難）と、どうやって発見・立証するか。請求項全体は「最も難しい要件」で決まります
   - 他社が回避するならどこを変えるか
   - **改善案**（参考にした既存特許の番号、効果、改善後の請求項の例）と、明細書に足すとよい別の実施形態、改善後の見込みランク
3. 点数・市場性・侵害立証は手で直せて、ランクはその場で再計算されます
4. 報告書（Word / Markdown）に「知財評価（参考）」として入ります

**criteria.json の形式**（値は各自の基準に合わせて記入）

```json
{
  "title": "表示名", "note": "注意書き",
  "rankMatrix": { "rowsLabel": "市場性", "colsLabel": "権利内容",
    "rows": ["A","B","C","D"], "cols": ["A","B","C","D"],
    "table": [["A","A","B","B"], ["…"], ["…"], ["…"]], "page": 1 },
  "rightsItems": [ { "key": "proof", "name": "項目名", "max": 5, "pages": [1], "guide": ["判断の観点", "…"] } ],
  "penalties": [ { "key": "disclosure", "name": "減点項目", "points": -1 } ],
  "rightsRankThresholds": { "A": 8, "B": 6, "C": 4, "provisional": true, "note": "合計点→ランクの換算" },
  "marketGuide": { "hints": ["市場性の観点"], "note": "" },
  "proofApproaches": [ { "order": 1, "method": "立証の方法", "note": "" } ],
  "lowObservability": [ { "field": "分野", "example": "例", "approach": "推認の方法" } ],
  "principles": ["原則"]
}
```

`table[i][j]` は「行 = rowsLabel の i 番目 × 列 = colsLabel の j 番目」のランクです。権利内容のランクは、`rightsItems` の点数合計（＋`penalties`）を `rightsRankThresholds` で換算して求めます。

### ⑦ 報告書
- 報告日・検索日・所属・氏名を入力し、結論文を確認
- **「Word(.docx)で保存」**：1. 出願特許名 / 2. 検索日 / 3. 検索式（表） / 4. 調査結果（関連文献の表付き） / 5. 狙いたい権利範囲（⑤を作成した場合）
- 「判定一覧をCSVで保存」「Markdownをコピー」も可

### 案件ごとの保存
- 右上 **「プロジェクト保存」** で案件ごとに JSON を書き出し、**「プロジェクト読込」** で戻せます
- **「新規」**（2 回押し）で白紙に戻ります

---

## 4. データの保存場所・バックアップ・アンインストール

| 内容 | 場所 |
|---|---|
| 作業中のデータ（自動保存） | `~/Library/Application Support/PatentAssist/state.json` |
| AI 設定（方式・モデル名） | `~/Library/Preferences/jp.local.patentassist.plist` |
| API キー | キーチェーン（項目名 `jp.local.patentassist`） |
| 特許DBからダウンロードしたファイル | `~/Library/Application Support/PatentAssist/downloads/` |
| 判断基準（アプリから読み込んだもの） | `~/Library/Application Support/PatentAssist/guidelines/`（Linux：`~/.local/share/PatentAssist/guidelines/`） |
| 特許DBの接続先URL | 上の AI 設定と同じ（`dbURL`） |

**アンインストール**

```bash
rm -rf "/Applications/特許調査アシスタント.app"
rm -rf ~/Library/Application\ Support/PatentAssist
defaults delete jp.local.patentassist
security delete-generic-password -s jp.local.patentassist 2>/dev/null
```

---

## 5. トラブルシューティング

| 症状 | 対処 |
|---|---|
| `swiftc が見つかりません` | `xcode-select --install` |
| `SDK is not supported by the compiler` / `redefinition of module 'SwiftBridging'` | 開発ツールの入れ直し（[2-1](#2-1-開発ツールcommand-line-toolsを入れる) の注意参照）。解決しない場合は App Store で Xcode を入れて一度起動すると、`build.sh` が自動でそちらを使います |
| その他のビルドエラー | `build/compile.log` に全文があります |
| `permission denied: ./build.sh` | `chmod +x build.sh scripts/assemble.sh` |
| 「AI: 未設定」のまま | 「AI設定」で方式を選び「保存」。Claude Code の場合は `which claude` のパスを手動指定 |
| 接続テストで `Claude Code エラー` | ターミナルで `claude` を起動してログインできるか確認。`claude -p "テスト"` で応答が返るか確認 |
| 接続テストで `APIエラー` | キーの貼り間違い、残高、モデル名を確認 |
| PDF を読み込んでも「文献を検出できず」 | 画像だけの PDF（スキャン）は文字を取り出せません。PLINES の CSV 保存を使ってください |
| AI の出力を読み取れませんでした | もう一度実行。繰り返す場合は文献数を減らす |
| 別の Mac にコピーしたアプリが開かない | 右クリック →「開く」。またはその Mac で `./build.sh install` し直す |

---

## 6. フォルダ構成と開発メモ

```
patent-assist/
├── build.sh               # ビルド・インストール（./build.sh [install|web]）
├── scripts/
│   └── assemble.sh        # web/src を 1 枚の index.html に結合
├── linux/                 # Linux 版（run.sh で起動、server.py が macOS 版の Swift 部分の代わり）
├── app/                   # macOS ネイティブ部分
│   ├── Sources/main.swift # ウインドウ(WKWebView)・AI呼び出し・保存・キーチェーン
│   ├── Info.plist
│   └── icon.png
├── web/src/               # 画面（HTML/CSS/JS）
│   ├── template.html      # 画面の骨組みと CSS（/*PARSER*/ /*APP*/ に JS が入る）
│   ├── parser.js          # PLINES の PDF（Shift_JIS フォント）を直接解析するパーサ
│   ├── princess-agent.js  # 特許DBの検索画面を自動操作するスクリプト（DBのウインドウ内で実行）
│   └── app.js             # 画面ロジック・プロンプト・報告書(docx)生成
└── docs/                  # README 用スクリーンショット
```

**仕組み**

- 画面は HTML/JS、アプリ本体は Swift の WKWebView で表示しています。
- JS → Swift は `window.webkit.messageHandlers.native.postMessage({type, ...})` で呼び出します（`save` / `getSettings` / `setSettings` / `ask` / `cancel` / `saveFile` / `copy` / `dbOpen` / `dbRun`）。
- `dbRun` は DB のウインドウで `princess-agent.js` を `callAsyncJavaScript` で実行します（アクション：`status` / `search` / `csv` / `diagnose`）。DB のウインドウでのダウンロードは `~/Library/Application Support/PatentAssist/downloads/` に保存され、`window.__onDBFile` で画面に渡されて取り込まれます。
- `ask` は設定に応じて `claude -p --output-format text --model <haiku|sonnet|opus>`（標準入力でプロンプトを渡す）または `POST https://api.anthropic.com/v1/messages` を実行します。
- PLINES の一覧印刷 PDF は文字が Shift_JIS 系のフォント（90ms-RKSJ-H、Unicode 対応表なし）で埋め込まれており、一般的な PDF ライブラリでは文字化けします。そのため `parser.js` で PDF の中身を直接読み、座標から 1 件ずつの枠に分割しています。それ以外の PDF は pdf.js で読みます。
- AI へのプロンプトは `app.js` の `promptAnalyze` / `promptRefine` / `promptJudge` / `promptOverall` / `promptScope` にあります。判定基準や出力形式を変えたいときはここを編集します。

**画面だけ手早く確認する**

```bash
./build.sh web     # build/web/index.html を作ってブラウザで開く（AI 機能は無効）
```

`web/src/` を編集したら `./build.sh install` で再ビルドしてください。

---

## 7. GitHub に上げる・更新する

> **⚠ 非公開（Private）リポジトリを推奨します。**
> 未公開の特許内容が含まれるファイルを誤って公開しないよう、`.gitignore` で **PDF / Word / CSV / プロジェクト保存ファイル（`特許調査_*.json`）/ `samples/` / `private/`** は Git に入らない設定にしてあります。
> サンプルを置きたいときは `samples/` フォルダに入れてください（Git には上がりません）。

### 初回（新しくリポジトリを作る）

**GitHub CLI（gh）を使う場合**

```bash
cd patent-assist
git init
git add .
git commit -m "Initial commit: 特許調査アシスタント"
gh auth login                                   # 初回のみ
gh repo create patent-assist --private --source=. --push
```

**ブラウザで作る場合**

1. https://github.com/new で `patent-assist` を **Private** で作成（README などは追加しない）
2. ターミナルで:
   ```bash
   cd patent-assist
   git init
   git add .
   git commit -m "Initial commit: 特許調査アシスタント"
   git branch -M main
   git remote add origin https://github.com/<あなたのユーザー名>/patent-assist.git
   git push -u origin main
   ```

上げる前に `git status` で、PDF や原稿などが含まれていないことを確認してください。

### 変更を反映する

```bash
git add .
git commit -m "変更内容のメモ"
git push
```

### 別の Mac で使う

```bash
git clone https://github.com/<あなたのユーザー名>/patent-assist.git
cd patent-assist
./build.sh install
```

その後、[2-4](#2-4-ai-を設定する) の AI 設定を行ってください（設定・作業データはローカル（PC ごと）に保存されます。作業を移すときは「プロジェクト保存」した JSON を持っていきます）。

---

## 8. 注意事項

- AI の判定・分類コード・所見は、主に要約などをもとにした **参考情報** です。最終判断は公報全文を確認したうえで行ってください。
- Claude Code / API を使う場合、入力した原稿や文献の内容は Anthropic のサービスに送信されます。所属組織の情報管理ルールを確認してから利用してください。
- PLINES / Shareresearch は各提供元のサービスです。本アプリは PLINES からダウンロードしたファイルを読み込むだけで、PLINES に自動でアクセスすることはありません。
