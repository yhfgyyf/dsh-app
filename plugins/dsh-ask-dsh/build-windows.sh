#!/bin/sh
# Run from the source checkout before npm pack for the universal plugin.
set -eu
cd "$(dirname "$0")"
"${ZIG:-zig}" cc -target x86_64-windows-gnu -std=c11 -DASK_DSH_PLUGIN -Os -s \
  -municode -Wl,--subsystem,windows ../../scripts/ask-dsh-host.c -lshell32 -o src/ask-dsh.exe
