#!/usr/bin/env bash
set -euo pipefail

git diff --check "$(git hash-object -t tree /dev/null)" HEAD

npm ci --no-audit --no-fund
npm run check

shopt -s globstar nullglob
components=(src/**/*.astro tests/**/*.astro)
if (( ${#components[@]} )); then
  ASTRO_TELEMETRY_DISABLED=1 npx --no-install astro check
fi

# Dev Container で共有している他プロジェクトのブラウザも残す。
PLAYWRIGHT_SKIP_BROWSER_GC=1 npx --no-install playwright install chromium
npm test
