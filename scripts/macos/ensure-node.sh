#!/bin/bash
# Zuvo Studio (zuoyi-ppt) — macOS/Linux launcher support.
#
# Makes a Node.js 20+ runtime available even when started from Finder
# (double-clicked .command or the generated Zuvo Studio.app), where PATH is the
# minimal system default (/usr/bin:/bin:/usr/sbin:/sbin) and Homebrew/nvm are not
# on the path. Safe to source from bash launchers.
#
# Usage:
#   source "$(dirname "$0")/scripts/macos/ensure-node.sh"
#   zppt_require_node || { echo "Node 20+ not found"; read -r; exit 1; }
#   "$NODE_BIN" src/app/cli.js start

# Prepend a directory to PATH if it exists and is not already present.
_zppt_prepend_path() {
  local d="$1"
  [ -d "$d" ] || return 0
  case ":$PATH:" in
    *":$d:"*) return 0 ;;
  esac
  PATH="$d:$PATH"
}

# Build a PATH that includes the common macOS Node installs.
_zppt_setup_node_path() {
  local d
  # Priority-ordered candidate bin directories (explicit + version managers).
  local -a dirs=(
    /opt/homebrew/opt/node@24/bin
    /opt/homebrew/opt/node@22/bin
    /opt/homebrew/opt/node@20/bin
    /opt/homebrew/opt/node/bin
    /usr/local/opt/node/bin
    /opt/homebrew/bin
    /opt/homebrew/sbin
    /usr/local/bin
    "$HOME/.volta/bin"
    "$HOME/.local/bin"
    # Homebrew versioned kegs (any node@XX), Intel + Apple Silicon.
    /opt/homebrew/opt/node@*/bin
    /usr/local/opt/node@*/bin
    # nvm
    "$HOME"/.nvm/versions/node/*/bin
    # fnm (both Linux-style and macOS Application Support layouts)
    "$HOME/.local/share/fnm/node-versions"/*/installation/bin
    "$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin
  )
  for d in "${dirs[@]}"; do
    _zppt_prepend_path "$d"
  done
  export PATH
  hash -r 2>/dev/null || true
}

# Print the path to a Node binary whose major version is >= 20, or return 1.
_zppt_find_node() {
  local bin major b
  # 1) Whatever the prepared PATH resolves to.
  if command -v node >/dev/null 2>&1; then
    bin="$(command -v node)"
    major="$("$bin" -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
    if [ -n "$major" ] && [ "$major" -ge 20 ] 2>/dev/null; then
      printf '%s\n' "$bin"
      return 0
    fi
  fi
  # 2) Fallback: scan well-known install locations directly.
  local -a candidates=(
    /opt/homebrew/opt/node@*/bin/node
    /usr/local/opt/node@*/bin/node
    /opt/homebrew/bin/node
    /usr/local/bin/node
    "$HOME"/.nvm/versions/node/*/bin/node
    "$HOME/.volta/bin/node"
    "$HOME/.local/share/fnm/node-versions"/*/installation/bin/node
    "$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin/node
  )
  for b in "${candidates[@]}"; do
    [ -x "$b" ] || continue
    major="$("$b" -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
    if [ -n "$major" ] && [ "$major" -ge 20 ] 2>/dev/null; then
      printf '%s\n' "$b"
      return 0
    fi
  done
  return 1
}

# Source-friendly entry point: sets NODE_BIN, returns 0 on success.
zppt_require_node() {
  _zppt_setup_node_path
  NODE_BIN="$(_zppt_find_node)"
  if [ -z "$NODE_BIN" ]; then
    echo "" >&2
    echo "[zuvo] 没有找到 Node.js 20 或更新版本。" >&2
    echo "        请先双击 Install-Zuoyi-PPT.command，或在终端安装：" >&2
    echo "          brew install node" >&2
    echo "        也可以从 https://nodejs.org/ 下载 LTS 安装包。" >&2
    return 1
  fi
  export NODE_BIN
  return 0
}
