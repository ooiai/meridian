#!/bin/sh
set -eu
cd "$(dirname "$0")"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
rustc --edition=2024 ../../../../backend/crates/api-http/export.rs -o "$temp/export"
if [ "${1:-}" = --print ]; then
    "$temp/export"
    exit
fi
"$temp/export" > "$temp/browser-routes.json"
if ! cmp -s "$temp/browser-routes.json" browser-routes.json; then
    mv "$temp/browser-routes.json" browser-routes.json
fi
