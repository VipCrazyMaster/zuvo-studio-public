#!/bin/bash
# Zuvo Studio (zuoyi-ppt) — macOS 停止本目录启动的后台服务（不会动其他程序）。
# 对应 Windows 的 Stop-Zuoyi-PPT.bat。
cd "$(dirname "$0")" || exit 1
ZUVO_DIR="$(pwd)"
# shellcheck source=scripts/macos/ensure-node.sh
source "$ZUVO_DIR/scripts/macos/ensure-node.sh"

if ! zppt_require_node; then
  echo "找不到 Node.js，无法停止服务。"
  echo "按回车键关闭窗口..."
  read -r
  exit 1
fi

"$NODE_BIN" src/app/cli.js stop
code=$?

echo ""
echo "完成，窗口将在几秒后关闭。"
sleep 4
exit "$code"
