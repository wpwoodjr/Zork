#!/bin/sh
# Test and publish the site: web/ is pushed as a single commit to the gh-pages
# branch, which GitHub Pages serves. main keeps only the source.
set -e
cd "$(dirname "$0")"

node test/fuzz.js

src=$(git rev-parse --short HEAD)
[ -z "$(git status --porcelain)" ] || src="$src plus uncommitted changes"
remote=$(git remote get-url origin)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -R web/. "$tmp/"
cd "$tmp"
# Stamp the service worker with a hash of the site, so each deploy that
# changes anything installs a fresh offline cache.
version=$(cat $(ls | sort) | sha256sum | cut -c1-12)
sed -i "s/@@VERSION@@/$version/" sw.js
touch .nojekyll   # serve files as-is, skip Jekyll
git init -q -b gh-pages
git add -A
git commit -q -m "Deploy site from $src"
git push -q -f "$remote" gh-pages
echo "Deployed $src (version $version) → https://wpwoodjr.github.io/Zork/ (live in a minute or so)"
