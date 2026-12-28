#!/bin/bash
# Zuvo Studio (zuoyi-ppt) — macOS 日常启动。
# 双击：复用已在运行的服务，否则在后台启动，等待健康检查后用默认浏览器打开 Studio。
# 对应 Windows 的 Start-Zuoyi-PPT.bat。
cd "$(dirname "$0")" || exit 1
ZUVO_DIR="$(pwd)"
# shellcheck source=scripts/macos/ensure-node.sh
source "$ZUVO_DIR/scripts/macos/ensure-node.sh"

if ! zppt_require_node; then
  echo ""
  echo "按回车键关闭窗口..."
  read -r
  exit 1
fi

"$NODE_BIN" src/app/cli.js start
code=$?

echo ""
if [ "$code" -eq 0 ]; then
  echo "Studio 已在后台运行，并已在浏览器打开 http://127.0.0.1:4317/"
  echo "这个窗口可以关闭。停止服务请双击 Stop-Zuoyi-PPT.command。"
  sleep 6
else
  echo "启动未成功（退出码 $code）。"
  echo "如果是第一次使用，请先双击 Install-Zuoyi-PPT.command 安装依赖；或查看上方信息。"
  echo "按回车键关闭窗口..."
  read -r
fi
exit "$code"
