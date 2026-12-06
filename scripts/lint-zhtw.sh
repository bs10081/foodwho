#!/bin/bash
# zhtw-mcp 文字閘門（Phase 0）：所有 UI 文案、郵件模板提交前必須通過。
#
# 用法：
#   scripts/lint-zhtw.sh          # 檢查（只對「新問題」失敗，已知問題在基線裡）
#   scripts/lint-zhtw.sh --fix    # 自動修正安全層級的問題（簡轉繁、別字）
#   scripts/lint-zhtw.sh --update-baseline   # 重新產生基線（確認現況後才做）
#
# 規則（AGENTS.md › 文字閘門）：
#   - errors 一律失敗；warnings 超過基線失敗；info 不擋（註解標點之類）。
#   - 假陽性（如「一次性連結」被建議改「拋棄式」）收進基線，
#     不要改壞既有用詞。
#   - 新文案（locale、郵件模板、條款）先過 zhtw-mcp 再進程式碼。
#
# 相容 macOS 預設 bash 3.2（空陣列在 set -u 下要用 ${arr[@]+...} 展開）。
set -eo pipefail

ZHTW="${ZHTW_BIN:-$HOME/.local/bin/zhtw-mcp}"
if [ ! -x "$ZHTW" ]; then
  echo "lint-zhtw: 找不到 zhtw-mcp（$ZHTW），可用 ZHTW_BIN 指定路徑" >&2
  exit 2
fi

REPO="$(cd "$(dirname "$0")/.." && pwd)"
BASELINE="$REPO/scripts/zhtw-baseline.txt"

# 掃描範圍：前端 zh-TW 文案＋郵件模板（含用中文的使用者 facing 字串）。
# 注意：zhtw-mcp 的目錄递归不認 .ts（只認 explicit paths/glob），
# 所以 locale 檔用 glob 展開。
TARGETS=()
for f in "$REPO"/src/i18n/locales/zh-TW/*.ts; do
  [ -f "$f" ] && TARGETS+=("$f")
done
TARGETS+=("$REPO/worker/notify/templates.ts" "$REPO/worker/email/send.ts")

FIX_ARGS=""
if [ "${1:-}" = "--fix" ]; then
  FIX_ARGS="--fix=lexical_safe"
elif [ "${1:-}" = "--update-baseline" ]; then
  FIX_ARGS="--update-baseline"
fi

BASELINE_ARG="--baseline $BASELINE"
if [ ! -f "$BASELINE" ] && [ "$FIX_ARGS" != "--update-baseline" ]; then
  echo "lint-zhtw: 基線不存在（$BASELINE），先跑 --update-baseline" >&2
  exit 2
fi

# shellcheck disable=SC2086
if [ "$FIX_ARGS" = "--update-baseline" ]; then
  # 更新基線時不設警告門檻（基線就是要收現況），寫完檔即成功。
  "$ZHTW" lint "${TARGETS[@]}" \
    --content-type plain \
    --relaxed \
    --detect-ai \
    --max-errors 0 \
    $BASELINE_ARG \
    --update-baseline \
    --format compact
  exit 0
fi

"$ZHTW" lint "${TARGETS[@]}" \
  --content-type plain \
  --relaxed \
  --detect-ai \
  --max-errors 0 \
  --max-warnings 0 \
  $BASELINE_ARG \
  $FIX_ARGS \
  --format compact
