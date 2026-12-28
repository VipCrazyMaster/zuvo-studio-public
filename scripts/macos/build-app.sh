#!/bin/bash
# 生成并安装一个 macOS 薄封装应用「Zuvo Studio.app」。
#
# 双击该 .app：source 本仓库的 Node 环境引导 -> node src/app/cli.js start
# （后台复用/启动服务并打开默认浏览器），启动器随即退出，服务作为独立后台进程运行。
#
# 仓库绝对路径在构建时写进 .app；如果之后移动了仓库文件夹，重新运行本脚本即可。
# 用法：bash scripts/macos/build-app.sh
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
APP_NAME="Zuvo Studio"
APP_ID="com.zuoyi.studio"

VERSION="$(sed -nE 's/.*"version": *"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' "$REPO_DIR/package.json" | head -1)"
VERSION="${VERSION:-1.3.6}"

# 安装目标：/Applications 可写则用之（admin 组），否则用用户级 ~/Applications。
TARGET_DIR="/Applications"
if [ ! -w "$TARGET_DIR" ]; then
  TARGET_DIR="$HOME/Applications"
  mkdir -p "$TARGET_DIR"
fi
TARGET_APP="$TARGET_DIR/$APP_NAME.app"

BUILD_ROOT="$(mktemp -d)"
trap 'rm -rf "$BUILD_ROOT"' EXIT
APP="$BUILD_ROOT/$APP_NAME.app"
CONTENTS="$APP/Contents"
MACOS="$CONTENTS/MacOS"
RES="$CONTENTS/Resources"
mkdir -p "$MACOS" "$RES"

# --- Info.plist（$VARIABLES 在构建时展开） ---
cat > "$CONTENTS/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>$APP_ID</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>zuvo-studio-launcher</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

# --- 启动器可执行文件（quoted heredoc：运行时变量原样保留，仅替换仓库占位符） ---
cat > "$MACOS/zuvo-studio-launcher" <<'LAUNCHER'
#!/bin/bash
# 由 scripts/macos/build-app.sh 生成。__ZUVO_REPO__ 在安装时替换为仓库绝对路径。
ZUVO_REPO="__ZUVO_REPO__"
LOG_DIR="$ZUVO_REPO/.zppt/logs"
mkdir -p "$LOG_DIR" 2>/dev/null
LOG="$LOG_DIR/app-launcher.log"

{
  echo "---- $(date '+%Y-%m-%d %H:%M:%S') launch ----"
  if [ ! -d "$ZUVO_REPO" ]; then
    echo "仓库目录不存在：$ZUVO_REPO"
    osascript -e "display dialog \"找不到 Zuvo Studio 的程序目录：$ZUVO_REPO\n\n如果移动了文件夹，请在仓库里重新运行 scripts/macos/build-app.sh。\" with title \"Zuvo Studio\" buttons {\"OK\"} default button 1 with icon caution" >/dev/null 2>&1
    exit 1
  fi
  # shellcheck source=scripts/macos/ensure-node.sh
  source "$ZUVO_REPO/scripts/macos/ensure-node.sh"
  if ! zppt_require_node; then
    echo "未找到 Node.js 20+"
    osascript -e "display dialog \"没有找到 Node.js 20 或更新版本。\n\n请先双击仓库里的 Install-Zuoyi-PPT.command，或运行 brew install node。\" with title \"Zuvo Studio\" buttons {\"OK\"} default button 1 with icon caution" >/dev/null 2>&1
    exit 1
  fi
  cd "$ZUVO_REPO" || exit 1
  "$NODE_BIN" src/app/cli.js start
  code=$?
  echo "cli start exit=$code"
  if [ "$code" -ne 0 ]; then
    osascript -e "display dialog \"Zuvo Studio 启动未成功（退出码 $code）。\n\n请先双击 Install-Zuoyi-PPT.command 完成安装，或查看日志：\n$LOG\" with title \"Zuvo Studio\" buttons {\"OK\"} default button 1 with icon caution" >/dev/null 2>&1
  fi
  exit "$code"
} >>"$LOG" 2>&1
LAUNCHER

# 把占位符替换为真实仓库路径（转义 sed 替换串里的 \ & | ）。
escaped_repo="$(printf '%s' "$REPO_DIR" | sed 's/[\\&|]/\\&/g')"
sed -i '' "s|__ZUVO_REPO__|$escaped_repo|g" "$MACOS/zuvo-studio-launcher"
chmod +x "$MACOS/zuvo-studio-launcher"

# 可选图标：若 scripts/macos/ZuvoStudio.icns 存在则使用。
if [ -f "$SCRIPT_DIR/ZuvoStudio.icns" ]; then
  cp "$SCRIPT_DIR/ZuvoStudio.icns" "$RES/ZuvoStudio.icns"
  /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string ZuvoStudio.icns" "$CONTENTS/Info.plist" 2>/dev/null || true
fi

# 安装（覆盖旧版本）。
echo "安装 $APP_NAME.app -> $TARGET_APP"
rm -rf "$TARGET_APP"
cp -R "$APP" "$TARGET_APP"

# 刷新 LaunchServices 注册（best-effort）。
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$TARGET_APP" 2>/dev/null || true

echo "完成：$TARGET_APP"
echo "仓库路径：$REPO_DIR"
echo "日志：$REPO_DIR/.zppt/logs/app-launcher.log"
