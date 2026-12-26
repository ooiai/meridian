#!/bin/sh
set -eu
cd "$(dirname "$0")/../../../.."
if ! rustup target list --installed | grep -qx wasm32-wasip1; then
    rustup target add wasm32-wasip1
fi
cargo build --locked --release -p meridian-terminal-noise --target wasm32-wasip1
src="${CARGO_TARGET_DIR:-target}/wasm32-wasip1/release/meridian_terminal_noise.wasm"
out=frontend/apps/console/src/features/workspace/terminal.wasm
if ! cmp -s "$src" "$out"; then install -m644 "$src" "$out"; fi
