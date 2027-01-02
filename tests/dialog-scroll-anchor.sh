#!/usr/bin/env bash
# 對話往上捲時圖片晚到不推動內容的驗收:假資料模式執行 tests/dialog-scroll-anchor.e2e.js。
# 用法:先 npm run build:test,再在 app 資料夾執行 bash tests/dialog-scroll-anchor.sh。不碰正式資料,也不消耗額度。
set -u
cd "$(dirname "$0")/.."
T="$(cygpath -u "$TEMP")/nexus-anchor-$$-$RANDOM"
mkdir -p "$T/shots" "$T/profile"
PORT=$((40000 + RANDOM % 9000))
export NEXUS_FAKE=1 NEXUS_REMOTE_PORT=$PORT NEXUS_HOOKS_PORT=$((PORT + 1)) NEXUS_DATA_DIR="$(cygpath -w "$T/profile")" NEXUS_TEST_DIR="$(cygpath -w "$T/shots")" \
  NEXUS_TEST_SCRIPT="$(pwd -W)/tests/dialog-scroll-anchor.e2e.js"
timeout 480 ./node_modules/electron/dist/electron.exe . --mute-audio 2>&1 | grep -E '^\[test\]' | cut -c1-400
echo "截圖位置:$(cygpath -w "$T/shots")"
