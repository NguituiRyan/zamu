#!/usr/bin/env bash
# apt-get that cannot hang a render: each try is stopped after 100 s and started again. usage: bash film/tools/apt.sh ffmpeg ...
O="-o DPkg::Lock::Timeout=30 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o Acquire::Retries=2"
for i in 1 2 3 4 5; do
  sudo timeout -k 5 60 apt-get update -qq $O || true
  sudo DEBIAN_FRONTEND=noninteractive timeout -k 5 100 apt-get install -y -qq --no-install-recommends $O "$@" >/dev/null && exit 0
  echo "try $i of apt failed or hung, again"; sudo dpkg --configure -a || true; sleep 3
done
exit 1
