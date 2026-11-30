#!/bin/bash
# Download and install wasi-sdk into deps/ for wasm builds.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPS="$ROOT/deps"
mkdir -p "$DEPS"

ARCH="$(uname -m)"
OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
VER="26"
FULL_VER="26.0"

if [ "$ARCH" = "x86_64" ]; then
    ARCH_TAG="x86_64"
elif [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ]; then
    ARCH_TAG="arm64"
else
    echo "Unsupported architecture: $ARCH" >&2
    exit 1
fi

TARBALL="wasi-sdk-${FULL_VER}-${ARCH_TAG}-${OS}.tar.gz"
URL="https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${VER}/${TARBALL}"

echo "Downloading wasi-sdk ${VER} for ${OS}-${ARCH_TAG}..."
echo "URL: $URL"
curl -fL --progress-bar "$URL" -o "$DEPS/$TARBALL"
echo "Extracting to $DEPS..."
tar -xzf "$DEPS/$TARBALL" -C "$DEPS"
rm "$DEPS/$TARBALL"
echo "wasi-sdk installed successfully into $DEPS"
