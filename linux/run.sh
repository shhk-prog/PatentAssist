#!/bin/bash
# 特許調査アシスタント (Linux) 起動スクリプト
#   ./linux/run.sh            → 画面を組み立てて起動（ブラウザが開きます）
#   PATENT_ASSIST_PORT=9000 ./linux/run.sh   → ポート変更
#   PATENT_ASSIST_NO_BROWSER=1 ./linux/run.sh → ブラウザを自動で開かない
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=build/linux-web
mkdir -p "$OUT/vendor"
scripts/assemble.sh "$OUT/index.html" >/dev/null
V="$OUT/vendor"
get() { [ -s "$V/$1" ] || curl -fsSL -o "$V/$1" "$2" || { rm -f "$V/$1"; echo "  ($1: 取得失敗。起動時にネットから読み込みます)"; }; }
get jszip.min.js      https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js
get pdf.min.js        https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js
get pdf.worker.min.js https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js
exec /usr/bin/env python3 linux/server.py
