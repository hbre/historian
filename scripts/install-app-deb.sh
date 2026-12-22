#!/bin/sh
# Builds the .deb of the standalone app and installs it with dpkg (asks for the sudo password).
# Usage: sh scripts/install-app-deb.sh
set -eu

cd "$(dirname "$0")/.."

# true if the rustc on PATH is 1.94 or newer
rust_is_new_enough() {
  rustc -V 2>/dev/null | awk '{ split($2, v, "."); exit !(v[1] > 1 || v[2] >= 94) }'
}

# Ubuntu installs newer compilers (apt install rustc-1.97 cargo-1.97) beside the default one.
if ! rust_is_new_enough; then
  newest=$(find /usr/lib -maxdepth 1 -name "rust-1.*" 2>/dev/null | sort -V | tail -n 1)
  [ -z "$newest" ] || PATH="$newest/bin:$PATH"
fi
if ! rust_is_new_enough || ! command -v cargo >/dev/null; then
  echo "Rust 1.94 or newer is needed (https://rustup.rs, or apt install rustc-1.97 cargo-1.97)." >&2
  exit 1
fi
echo "Using $(rustc -V)"

bundle=src-tauri/target/release/bundle/deb
rm -f "$bundle"/*.deb # so that only the package of this build is installed
npm run app:build -- --bundles deb
sudo dpkg -i "$bundle"/*.deb
