#!/bin/sh
# Builds life.wasm from c/life.c. Needs clang and wasm-ld (lld).
set -e
cd "$(dirname "$0")"
clang --target=wasm32 -O2 -nostdlib -fno-builtin \
  -Wl,--no-entry -Wl,--strip-all \
  -o life.wasm c/life.c
echo "built life.wasm ($(wc -c < life.wasm) bytes)"
