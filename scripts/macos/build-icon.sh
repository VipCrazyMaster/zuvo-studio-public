#!/bin/bash
# Regenerate scripts/macos/ZuvoStudio.icns from docs/media/zuvo-studio.svg.
#
# The source SVG is full-bleed (the rounded rect fills the 96x96 viewBox), which
# is right for Windows/Android but looks oversized in Launchpad/Dock. macOS
# Big Sur+ app icons place the squircle on an ~824/1024 centered grid with
# transparent margin, so we pad the artwork at render time (the original SVG is
# not modified). Requires macOS + Google Chrome (headless), sips and iconutil.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../.." && pwd)"
SVG="$REPO/docs/media/zuvo-studio.svg"
ICNS="$SCRIPT_DIR/ZuvoStudio.icns"
CHROME="${ZUVO_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"

GRID=1024   # output canvas
SHAPE=824   # visible squircle edge (~80.5% of GRID), matching the macOS icon grid

[ -x "$CHROME" ] || { echo "Chrome not found at $CHROME (set ZUVO_CHROME to override)"; exit 1; }
[ -f "$SVG" ] || { echo "missing $SVG"; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PROFILE="$WORK/chrome-profile"
mkdir -p "$PROFILE"

SVG_CONTENT="$(cat "$SVG")"
# ${SVG_CONTENT} is injected as a variable value, so any $/backticks inside the
# SVG are inserted literally and not re-expanded.
cat > "$WORK/icon.html" <<HTML
<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:transparent;width:${GRID}px;height:${GRID}px;overflow:hidden}
body{display:flex;align-items:center;justify-content:center}
svg{width:${SHAPE}px!important;height:${SHAPE}px!important;display:block;flex:0 0 auto}
</style>${SVG_CONTENT}
HTML

# Gitignored preview + stable render location.
MASTER="$REPO/.zppt/logs/zuvo-icon-1024.png"
mkdir -p "$(dirname "$MASTER")"
rm -rf "$PROFILE"

"$CHROME" --headless=new --disable-gpu --no-sandbox --hide-scrollbars \
  --force-color-profile=srgb --default-background-color=00000000 \
  --user-data-dir="$PROFILE" --window-size=${GRID},${GRID} \
  --screenshot="$MASTER" "file://$WORK/icon.html" >/dev/null 2>&1

[ -s "$MASTER" ] || { echo "icon render failed"; exit 1; }

ICONSET="$WORK/ZuvoStudio.iconset"
mkdir -p "$ICONSET"
sips -z 16 16     "$MASTER" --out "$ICONSET/icon_16x16.png"        >/dev/null
sips -z 32 32     "$MASTER" --out "$ICONSET/icon_16x16@2x.png"     >/dev/null
sips -z 32 32     "$MASTER" --out "$ICONSET/icon_32x32.png"        >/dev/null
sips -z 64 64     "$MASTER" --out "$ICONSET/icon_32x32@2x.png"     >/dev/null
sips -z 128 128   "$MASTER" --out "$ICONSET/icon_128x128.png"      >/dev/null
sips -z 256 256   "$MASTER" --out "$ICONSET/icon_128x128@2x.png"   >/dev/null
sips -z 256 256   "$MASTER" --out "$ICONSET/icon_256x256.png"      >/dev/null
sips -z 512 512   "$MASTER" --out "$ICONSET/icon_256x256@2x.png"    >/dev/null
sips -z 512 512   "$MASTER" --out "$ICONSET/icon_512x512.png"       >/dev/null
cp "$MASTER" "$ICONSET/icon_512x512@2x.png"

iconutil -c icns "$ICONSET" -o "$ICNS"
echo "wrote $ICNS"
echo "preview $MASTER"
