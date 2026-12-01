#!/bin/sh
# Test, build and publish the site: dist/ is pushed as a single commit to the
# gh-pages branch, which GitHub Pages serves. main keeps only the source.
set -e
cd "$(dirname "$0")"

node test/fuzz.js
python3 build.py

src=$(git rev-parse --short HEAD)
[ -z "$(git status --porcelain)" ] || src="$src plus uncommitted changes"
remote=$(git remote get-url origin)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -R dist/. "$tmp/"
touch "$tmp/.nojekyll"   # serve files as-is, skip Jekyll
cd "$tmp"
git init -q -b gh-pages
git add -A
git commit -q -m "Deploy site built from $src"
git push -q -f "$remote" gh-pages
echo "Deployed $src → https://wpwoodjr.github.io/Zork/ (live in a minute or so)"
