#!/bin/sh
# Installs what the build and the tests of the standalone app need on Ubuntu, Linux Mint and Debian,
# except Node and Rust (1.94 or newer, https://rustup.rs). Usage: sh scripts/install-linux-deps.sh
set -eu

sudo apt-get update
# xvfb to dbus: only for the tests
sudo apt-get install --yes --no-install-recommends \
  build-essential file libfuse2t64 librsvg2-dev libwebkit2gtk-4.1-dev libxdo-dev patchelf pkg-config xdg-utils \
  dbus x11-xkb-utils xauth xdotool xvfb
