#!/usr/bin/env bash
# Builds the website and publishes the finished files (dist/) to the gh-pages branch.
# GitHub Pages then serves that branch: Settings -> Pages -> Deploy from a branch -> gh-pages / (root).
set -euo pipefail
cd "$(dirname "$0")/.."
REMOTE="${1:-$(git remote get-url origin)}"
npm run build
tmp="$(mktemp -d)"
cp -r dist/. "$tmp"
touch "$tmp/.nojekyll"
git -C "$tmp" init -q -b gh-pages
git -C "$tmp" add -A
git -C "$tmp" -c user.name="${GIT_AUTHOR_NAME:-Jeewan0406}" -c user.email="${GIT_AUTHOR_EMAIL:-Jeewan0406@users.noreply.github.com}" \
  commit -q -m "${PUBLISH_MESSAGE:-Publish website $(date -u +%Y-%m-%dT%H:%M:%SZ)}"
git -C "$tmp" push -f "$REMOTE" gh-pages
rm -rf "$tmp"
echo "Published to the gh-pages branch."
