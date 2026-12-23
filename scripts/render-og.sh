#!/usr/bin/env bash
# Renders public/og.png (the link-preview card) from src/og.ts with the site's own fonts.
# Uses headless Chrome. Set CHROME to its path if it isn't in the usual place.
set -euo pipefail
cd "$(dirname "$0")/.."
chrome=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
[ -x "$chrome" ] || chrome=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

npx esbuild src/og.ts --bundle --format=esm --platform=node --log-level=warning --outfile="$tmp/og.mjs"
{
  printf '<!doctype html><meta charset="utf-8"><style>'
  sed "s#url(/fonts/#url(file://$PWD/public/fonts/#g" public/fonts/fonts.css
  printf 'body{margin:0}svg{display:block}</style>'
  node -e "import('$tmp/og.mjs').then((m) => process.stdout.write(m.OG_SVG))"
} > "$tmp/og.html"
"$chrome" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files --user-data-dir="$tmp/profile" \
  --virtual-time-budget=3000 --window-size=1200,630 --screenshot="$PWD/public/og.png" "file://$tmp/og.html" 2>/dev/null
echo "Wrote public/og.png"
