# PDF Translator — Local MLX

Apple Silicon Mac 上で `mlx-lm` を用いて **PLaMo 3 Translate (`pfnet/plamo-3-translate-0.8b-MLX-4bit`)** などのローカル MLX モデルを動かし、論文 PDF を読みながら翻訳できる 2 カラム Web アプリケーションです。

![PDF Translator 操作イメージ](docs/screenshot.png)

## 主な特徴

- **左ペイン（70%）: 論文 PDF ビューア**
  - **URL 読み込み / arXiv 検索**: PDF の直リンクや `arXiv (/abs/...)`・`OpenReview (/forum?id=...)`・arXiv ID の直接読み込みに加え、論文キーワード（または空欄）を入力して arXiv を検索し、候補一覧からそのまま取り込めます。
  - **ローカルファイル読み込み**: ファイル選択またはドラッグ＆ドロップでローカル PDF を表示します。
  - **範囲 OCR → 原文へ挿入（デフォルト）**: PDF 上の任意領域をドラッグ選択すると、macOS 標準の **Vision Framework**（`app/bin/vision_ocr`）により画像から高精度 OCR を行い、抽出テキストを右側上段の「原文」エリアへ挿入します。
  - **テキスト選択 → 原文へ挿入**: 「テキスト選択」モードに切り替えると、PDF 上のテキストを直接ドラッグ選択して原文エリアへ挿入できます。
  - **論文向けオプション**: 途中改行・ハイフン分断の自動整形（`改行整形`）、`追記` モード（デフォルト ON・末尾 `-` を除いて自動結合）、`自動翻訳` トグルを備えています。
- **右ペイン（30%）: 翻訳エリア（上段: 原文 / 下段: 訳文）**
  - `mlx_lm.stream_generate` によるストリーミング翻訳、54 言語＋やさしい日本語対応、文体（です・ます調 / だ・である調）・英語表記・文脈（Context）・用語集（Glossary）に対応。
  - 中央の境界線をドラッグして左右の幅比率を自由に調整できます。
- **動的モデル切り替え**: `hf download` で Hugging Face キャッシュ（`~/.cache/huggingface/hub`）に保存された他の MLX ウェイトを自動検出し、UI からメモリを解放しながら切り替え可能です。

---

## 動作要件

- **OS / ハードウェア**: Apple Silicon 搭載 Mac（macOS、Metal GPU および Vision Framework を使用）
- **パッケージ管理**: [uv](https://docs.astral.sh/uv/)（Python 3.11〜3.13 は `uv` が自動で準備します）
- **範囲 OCR ビルド用**: Xcode Command Line Tools（`swiftc`）

---

## 環境構築手順

### 1. Xcode Command Line Tools の確認（範囲 OCR 用）

範囲 OCR 機能（`app/bin/vision_ocr`）のビルドには macOS の `swiftc` を使用します。未インストールの場合は以下を実行してください。

```bash
xcode-select --install
```

### 2. Python 仮想環境と依存パッケージの構築（`uv`）

プロジェクトディレクトリ配下（`.venv`）に環境を構築します。

```bash
uv sync
```

### 3. 翻訳モデルのダウンロード

デフォルトモデル（PLaMo 3 Translate 0.8B MLX-4bit）を Hugging Face からダウンロードします。

```bash
uv run hf download pfnet/plamo-3-translate-0.8b-MLX-4bit
```

### 4. 範囲 OCR ヘルパー（`app/bin/vision_ocr`）のビルド

`app/bin/vision_ocr` は範囲 OCR を初回実行した際に [app/vision_ocr.swift](app/vision_ocr.swift) から**自動コンパイル**されます。事前にビルドして動作確認しておきたい場合は、以下を実行してください。

```bash
uv run python -c "from app.ocr import ensure_ocr_binary; print(ensure_ocr_binary())"
```

成功すると `app/bin/vision_ocr` が生成されます。

### 5. PDF.js アセット（同梱済み / 再取得する場合）

PDF 描画用の PDF.js（`app/static/vendor/pdfjs/pdf.min.mjs`, `pdf.worker.min.mjs`）はプロジェクト配下に同梱済みです。再取得が必要な場合は以下を実行してください。

```bash
mkdir -p app/static/vendor/pdfjs
curl -fsSL https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs -o app/static/vendor/pdfjs/pdf.min.mjs
curl -fsSL https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs -o app/static/vendor/pdfjs/pdf.worker.min.mjs
```

---

## 起動方法

```bash
uv run python main.py
```

起動後、ブラウザで `http://127.0.0.1:8000` を開いてください。

### 起動オプション

```bash
# ポートや初期モデルを指定して起動
uv run python main.py --port 8080 --model pfnet/plamo-3-translate-0.8b-MLX-4bit

# 起動時のモデル自動ロードをスキップして軽量起動
uv run python main.py --no-preload
```

---

## 操作方法

### 1. PDF を読み込む（左ペイン）
- **URL・arXiv ID から読み込む**: 上部の入力欄に PDF の URL（例: `https://arxiv.org/abs/1706.03762`）または arXiv ID（例: `1706.03762`）を入力し、**「読込 / 検索」** を押します。
- **arXiv で論文を検索する**: 入力欄に論文タイトルやキーワード（または空欄のまま）を入れて **「読込 / 検索」** を押すと候補一覧が表示され、クリックした論文の PDF をそのまま開けます。
- **ローカル PDF を開く**: **「ファイル」** ボタンから選択するか、PDF ビューア領域へファイルをドラッグ＆ドロップします。
- **拡大・ページ移動**: ツールバーの `‹ / ›` でページ移動、`− / + / 幅` で拡大率を調整できます。拡大しても左右に見切れず横スクロールで閲覧できます。

### 2. PDF から原文を取り込んで翻訳する
- **範囲 OCR（デフォルト ON）**: PDF 上で翻訳したい段落や図表の周囲をマウスでドラッグ選択します。
- **テキスト選択**: ツールバーで **「テキスト選択」** に切り替えると、PDF のテキストを直接ドラッグ選択できます。
- **原文への挿入動作**:
  - **原文エリアが空のとき**: 確認ポップオーバーを出さず、そのまま原文エリアへ挿入します。
  - **すでに原文が入っているとき（`追記` ON）**: 選択位置の近くに **`原文をクリア`** と **`原文に追加`（デフォルト・`Enter`）** の 2 択ポップオーバーが表示されます（`Esc` でキャンセル）。
  - `追記` ON で追加する際は、改行を入れず半角スペース 1 つで連結します。前の原文の末尾が半角ハイフン `-` の場合は、`-` を取り除いてスペースなしで結合します（ページ・段組み跨ぎの単語分断に対応）。
  - **`自動翻訳` チェックボックス** が ON のときは、原文への挿入と同時に右側下段へ自動で翻訳結果がストリーミング出力されます。

### 3. 翻訳のカスタマイズ・コピー（右ペイン）
- **手動翻訳 / ショートカット**: 原文を直接編集したあと、**「翻訳する」** ボタンまたは `Cmd / Ctrl + Enter` で翻訳できます。
- **言語・文体・表記の切り替え**: 原文/訳文の言語、日本語の **「文体」**（指定なし / です・ます調 / だ・である調）、英語の **「表記」**（アメリカ / イギリス）を切り替えると、原文が入っている場合は自動で再翻訳されます。
- **文脈（Context）・用語集（Glossary）**: 原文ヘッダーの **「詳細」** ボタンを押すと、背景情報や指定訳語のペアを設定できます。
- **コピー・クリア**: 原文（テキスト入力時に表示）および訳文のヘッダーにあるコピーボタンからワンクリックでクリップボードへコピーできます。中央の境界線をドラッグすると左右の幅比率を調整できます。

---

## 他のモデルへの切り替え方法

他の MLX ウェイトを追加する場合は、同様に `hf download` でダウンロードします（例）:

```bash
uv run hf download pfnet/plamo-3-translate-2b-MLX-4bit
```

ダウンロード後、ヘッダー右上の **再スキャンボタン**（または **モデル管理**）から一覧を更新し、モデルを選択するとメモリを解放しながら切り替わります。
