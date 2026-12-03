#!/bin/bash
# 特許調査アシスタント (macOS) ビルドスクリプト
#   ./build.sh           → build/特許調査アシスタント.app を作成して起動
#   ./build.sh install   → さらに /Applications にコピーして起動
#   ./build.sh web       → 画面(HTML)だけ作成: build/web/index.html（ブラウザで動作確認用）
set -uo pipefail
cd "$(dirname "$0")"

NAME="特許調査アシスタント"
APP="build/${NAME}.app"

if [ "${1:-}" = "web" ]; then
  mkdir -p build/web && scripts/assemble.sh build/web/index.html && open build/web/index.html
  exit 0
fi

rm -rf build
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web/vendor"
LOG="build/compile.log"; : > "$LOG"

ARCH="$(uname -m)"
OUT="$APP/Contents/MacOS/PatentAssist"

# --- コンパイラと SDK の組み合わせを順に試す ---
COMPILERS=()
command -v swiftc >/dev/null 2>&1 && COMPILERS+=("$(command -v swiftc)")
for X in /Applications/Xcode*.app; do
  [ -x "$X/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc" ] && \
    COMPILERS+=("$X/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc")
done
if [ ${#COMPILERS[@]} -eq 0 ]; then
  echo "❌ swiftc が見つかりません。次を実行してから再度 ./build.sh install してください:"
  echo "   xcode-select --install"
  exit 1
fi

SDKS=()
S="$(xcrun --show-sdk-path 2>/dev/null)"; [ -n "$S" ] && SDKS+=("$S")
for S in /Library/Developer/CommandLineTools/SDKs/MacOSX*.sdk /Applications/Xcode*.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX*.sdk; do
  [ -d "$S" ] && SDKS+=("$S")
done

echo "▶ コンパイル中…（うまくいく組み合わせを探します）"
OK=0
for C in "${COMPILERS[@]}"; do
  for S in "${SDKS[@]}"; do
    echo "--- $C / $S" >> "$LOG"
    if "$C" -O -swift-version 5 -sdk "$S" -target "${ARCH}-apple-macos12.0" \
        -o "$OUT" app/Sources/main.swift -framework Cocoa -framework WebKit -framework Security -framework PDFKit >> "$LOG" 2>&1; then
      echo "  ✓ $(basename "$S") で成功"; OK=1; break 2
    fi
  done
done

if [ $OK -ne 1 ]; then
  echo ""
  echo "❌ コンパイルできませんでした。"
  if grep -q "SDK is not supported by the compiler\|redefinition of module 'SwiftBridging'" "$LOG"; then
    echo "   原因: Mac の開発ツール（Command Line Tools）のバージョンが混在しています（アプリのコードの問題ではありません）。"
    echo "   次の2行を実行して開発ツールを入れ直し、終わったら ./build.sh install をもう一度実行してください:"
    echo ""
    echo "     sudo rm -rf /Library/Developer/CommandLineTools"
    echo "     xcode-select --install"
  else
    echo "   エラーの要点（全文は $LOG ）:"
    grep -m 15 "error:" "$LOG" | grep -v "^/Library/Developer/CommandLineTools/usr/include" | sed 's/^/     /'
  fi
  exit 1
fi

cp app/Info.plist "$APP/Contents/Info.plist"
scripts/assemble.sh "$APP/Contents/Resources/web/index.html" >/dev/null
cp web/src/princess-agent.js "$APP/Contents/Resources/web/princess-agent.js"
# 判断基準（社外秘など Git に入れないファイル）: private/guidelines/ にあればアプリに同梱する
if [ -d private/guidelines ]; then
  mkdir -p "$APP/Contents/Resources/guidelines"
  cp private/guidelines/criteria.json private/guidelines/guideline.pdf "$APP/Contents/Resources/guidelines/" 2>/dev/null || true
  echo "  判断基準を同梱しました（private/guidelines）"
fi

echo "▶ ライブラリ取得（同梱しておくとオフラインでもPDF/Word処理が動きます。失敗しても可）"
V="$APP/Contents/Resources/web/vendor"
curl -fsSL -o "$V/jszip.min.js"      https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js       || echo "  (jszip: スキップ)"
curl -fsSL -o "$V/pdf.min.js"        https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js        || echo "  (pdf.js: スキップ)"
curl -fsSL -o "$V/pdf.worker.min.js" https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js || echo "  (pdf.worker: スキップ)"

echo "▶ アイコン作成"
if [ -f app/icon.png ]; then
  ICONSET="build/AppIcon.iconset"; mkdir -p "$ICONSET"
  for s in 16 32 128 256 512; do
    sips -z $s $s app/icon.png --out "$ICONSET/icon_${s}x${s}.png" >/dev/null 2>&1
    d=$((s*2)); sips -z $d $d app/icon.png --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null 2>&1
  done
  iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns" 2>/dev/null || true
fi

echo "▶ 署名（ローカル用のアドホック署名）"
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true

echo "✅ 完成: $(pwd)/$APP"
if [ "${1:-}" = "install" ]; then
  rm -rf "/Applications/${NAME}.app"
  cp -R "$APP" /Applications/ && echo "✅ /Applications にインストールしました"
  open "/Applications/${NAME}.app"
else
  open "$APP"
fi
