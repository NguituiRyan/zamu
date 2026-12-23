#!/usr/bin/env bash
# ffmpeg without apt (on 22 Dec 2026 the runners' Ubuntu mirror hung for 15 minutes): the static Linux build that ffmpeg.org links to, from GitHub releases. Python packages from PyPI.
# usage: bash film/tools/ffmpeg.sh [python packages ...]    (ffmpeg is on PATH from the next step on)
set -e
B=https://github.com/BtbN/FFmpeg-Builds/releases/download/latest; mkdir -p ~/ff
if ! command -v ffmpeg >/dev/null; then
  for f in ffmpeg-n8.1-latest-linux64-gpl-8.1.tar.xz ffmpeg-n9.1-latest-linux64-gpl-9.1.tar.xz ffmpeg-master-latest-linux64-gpl.tar.xz; do
    curl -fsSL --retry 4 --retry-all-errors --connect-timeout 10 --max-time 120 -o /tmp/ff.tar.xz "$B/$f" && tar xJf /tmp/ff.tar.xz --strip-components=1 -C ~/ff && break || echo "$f not there, next"
  done
  echo "$HOME/ff/bin" >> "$GITHUB_PATH"; ~/ff/bin/ffmpeg -version | head -1
fi
[ $# = 0 ] || python3 -m pip install -q --break-system-packages "$@"
