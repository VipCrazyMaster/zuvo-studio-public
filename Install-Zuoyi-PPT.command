#!/bin/bash
# Zuvo Studio (zuoyi-ppt) — macOS 首次安装。
# 检查 Node、按 package-lock.json 安装依赖，然后可选配置 Codex Skill / MCP。
# 对应 Windows 的 Install-Zuoyi-PPT.bat。
cd "$(dirname "$0")" || exit 1
ZUVO_DIR="$(pwd)"
# shellcheck source=scripts/macos/ensure-node.sh
source "$ZUVO_DIR/scripts/macos/ensure-node.sh"

echo "== Zuvo Studio / zuoyi-ppt 首次安装（macOS） =="
echo ""

if ! zppt_require_node; then
  echo "按回车键关闭窗口..."
  read -r
  exit 1
fi
echo "Node：$("$NODE_BIN" -v)    npm：$(npm -v 2>/dev/null || echo '未找到')"
echo ""

if ! "$NODE_BIN" src/app/cli.js deps-ok; then
  if "$NODE_BIN" src/app/cli.js running >/dev/null 2>&1; then
    echo "zuoyi-ppt 正在运行。请先双击 Stop-Zuoyi-PPT.command 停止服务，再重新运行安装。"
    echo "按回车键关闭窗口..."
    read -r
    exit 1
  fi
  echo "正在按 package-lock.json 安装依赖（npm ci）..."
  echo ""
  if ! npm ci --no-audit --no-fund; then
    echo ""
    echo "[失败] npm ci 未成功。请检查网络后重新双击 Install-Zuoyi-PPT.command。"
    echo "按回车键关闭窗口..."
    read -r
    exit 1
  fi
  echo ""
fi

# 交互式首次设置（Codex Skill / MCP 等），与 Windows 安装脚本一致。
"$NODE_BIN" src/app/cli.js install
code=$?

echo ""
if [ "$code" -eq 0 ]; then
  echo "安装流程结束。以后双击 Start-Zuoyi-PPT.command 即可打开 Studio。"
else
  echo "安装未完成（退出码 $code）。可查看上方信息，修复后重新运行本脚本。"
fi
echo "按回车键关闭窗口..."
read -r
exit "$code"
