#!/bin/bash
# Build the same pinned Rust sources for Swift and JNI. Only fetch source blobs, not the model packs.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.cargo/bin:$PATH"
revision=25cfa0b2a486b4f72b5fd59fdd8c86367a8870b6
toolchain=1.97.1
export CARGO_TARGET_DIR="$PWD/.build/target"

case "$1" in
  prepare-android) targets=(aarch64-linux-android thumbv7neon-linux-androideabi i686-linux-android x86_64-linux-android) ;;
  ios) targets=(aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios) ;;
  arm64-v8a) targets=(aarch64-linux-android) ;;
  armeabi-v7a) targets=(thumbv7neon-linux-androideabi) ;;
  x86) targets=(i686-linux-android) ;;
  x86_64) targets=(x86_64-linux-android) ;;
  *) echo "Unsupported dictation platform: $1" >&2; exit 1 ;;
esac

mkdir -p .build
if ! command -v rustup >/dev/null; then
  if [[ ${GITHUB_ACTIONS:-} != true ]]; then
    echo 'Install rustup to build native dictation.' >&2
    exit 1
  fi
  # Keep the installer and toolchains inside the checkout on shared runners.
  export CARGO_HOME="$PWD/.build/cargo" RUSTUP_HOME="$PWD/.build/rustup"
  export PATH="$CARGO_HOME/bin:$PATH"
  if [[ ! -x $CARGO_HOME/bin/rustup ]]; then
    case "$(uname -s)-$(uname -m)" in
      Linux-x86_64)
        host=x86_64-unknown-linux-gnu
        verify=(sha256sum -c -)
        sha256=dda7234360b7f578ca8b0ddcb80145646fa61a67c1720a5abc7051b35c9fcb71 ;;
      Darwin-arm64)
        host=aarch64-apple-darwin
        verify=(shasum -a 256 -c -)
        sha256=ec1b9233e7f72990ecd8e62063fa7f6c3dfc2bec8e97f88bff165f9100ac696a ;;
      *) echo 'Unsupported native dictation runner.' >&2; exit 1 ;;
    esac
    curl -fsSL --retry 3 "https://static.rust-lang.org/rustup/archive/1.29.1/$host/rustup-init" -o .build/rustup-init
    echo "$sha256  .build/rustup-init" | "${verify[@]}"
    chmod +x .build/rustup-init
    .build/rustup-init -y --no-modify-path --default-toolchain none
  fi
fi

if [[ ! -f ".build/tinyasr/$revision" ]]; then
  temp=$(mktemp -d "$PWD/.build/source.XXXXXX")
  (
    cd "$temp"
    git init -q
    git remote add origin https://github.com/dkaraush/tinyasr.git
    git config remote.origin.promisor true
    git config remote.origin.partialclonefilter blob:none
    git fetch -q --depth=1 --no-tags --filter=blob:none origin "$revision"
    git checkout -q "$revision" -- Cargo.toml LICENSE src
    touch "$revision"
  )
  ln -sfn "$(basename "$temp")" .build/tinyasr
fi

if ! rustup run "$toolchain" rustc --version >/dev/null 2>&1; then
  rustup toolchain install "$toolchain" --profile minimal --no-self-update
fi
rustup target add --toolchain "$toolchain" "${targets[@]}"
if [[ $1 == prepare-android ]]; then exit 0; fi

for target in "${targets[@]}"; do
  cargo "+$toolchain" build --locked --offline --release --target "$target"
done

if [[ $1 == ios ]]; then
  out=../ios/Air/.build/NativeDictation.xcframework
  if [[ -e $out && $out -nt include/Dictation.h && $out -nt include/module.modulemap &&
        $out -nt build.sh && $out -nt "$CARGO_TARGET_DIR/aarch64-apple-ios/release/libdictation.a" &&
        $out -nt "$CARGO_TARGET_DIR/aarch64-apple-ios-sim/release/libdictation.a" &&
        $out -nt "$CARGO_TARGET_DIR/x86_64-apple-ios/release/libdictation.a" ]]; then
    exit 0
  fi
  mkdir -p .build/device .build/simulator
  cp "$CARGO_TARGET_DIR/aarch64-apple-ios/release/libdictation.a" .build/device/libNativeDictation.a
  xcrun lipo -create "$CARGO_TARGET_DIR"/{aarch64-apple-ios-sim,x86_64-apple-ios}/release/libdictation.a \
    -output .build/simulator/libNativeDictation.a
  stage=$(mktemp -d "$PWD/.build/xc.XXXXXX")
  trap 'rm -rf "$stage"' EXIT
  xcodebuild -create-xcframework \
    -library .build/device/libNativeDictation.a -headers include \
    -library .build/simulator/libNativeDictation.a -headers include \
    -output "$stage/NativeDictation.xcframework"
  mkdir -p "$out"
  rsync -a "$stage/NativeDictation.xcframework/" "$out/"
  touch "$out"
else
  cp "$CARGO_TARGET_DIR/${targets[0]}/release/libdictation.a" "$2"
fi
