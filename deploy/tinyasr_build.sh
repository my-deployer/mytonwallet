#!/usr/bin/env bash

# Builds `tinyasr.wasm` of `src/lib/tinyasr` from the pinned commit of https://github.com/dkaraush/tinyasr.
# rustc embeds source paths in the module, so the build repeats the directories of the author's machine.

set -euo pipefail

TINYASR_COMMIT=25cfa0b2a486b4f72b5fd59fdd8c86367a8870b6
RUST_TOOLCHAIN=1.97.1
AUTHOR_HOME=/home/uriel
AUTHOR_TOOLCHAIN=stable-x86_64-unknown-linux-gnu

if [ "$(uname -sm)" != "Linux x86_64" ]; then
  echo "Run the build on x86_64 Linux" >&2
  exit 1
fi

OUTPUT_DIR="$(cd "${1:-src/lib/tinyasr}" && pwd)"
SOURCE_DIR="$AUTHOR_HOME/projects/voice/tinyasr"

if [ -e "$AUTHOR_HOME" ]; then
  echo "$AUTHOR_HOME already exists, run the build in a fresh container" >&2
  exit 1
fi

trap 'rm -rf "$AUTHOR_HOME"' EXIT
mkdir -p "$SOURCE_DIR"
export RUSTUP_HOME="$AUTHOR_HOME/.rustup"

# With `rust-src` rustc embeds some standard library paths from the toolchain directory, as in the author's module
rustup toolchain install "$RUST_TOOLCHAIN" --no-self-update --profile minimal --target wasm32-unknown-unknown --component rust-src
mv "$RUSTUP_HOME/toolchains/$RUST_TOOLCHAIN-x86_64-unknown-linux-gnu" "$RUSTUP_HOME/toolchains/$AUTHOR_TOOLCHAIN"

git init --quiet "$SOURCE_DIR"
cd "$SOURCE_DIR"
git remote add origin https://github.com/dkaraush/tinyasr.git
git config remote.origin.promisor true
git config remote.origin.partialclonefilter blob:none
git fetch --quiet --depth=1 --no-tags --filter=blob:none origin "$TINYASR_COMMIT"
git checkout --quiet "$TINYASR_COMMIT" -- Cargo.toml src web/wasm

cd web/wasm
RUSTFLAGS="-C target-feature=+simd128" cargo "+$AUTHOR_TOOLCHAIN" build --release --target wasm32-unknown-unknown

cp target/wasm32-unknown-unknown/release/tinyasr_web.wasm "$OUTPUT_DIR/tinyasr.wasm"
