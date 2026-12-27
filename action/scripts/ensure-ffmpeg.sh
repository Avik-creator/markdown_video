#!/usr/bin/env bash
# Install ffmpeg and ffprobe when the runner does not have them.
#
# Packages are kept in MV_FFMPEG_PACKAGE_CACHE, which workflows restore with
# actions/cache. A run with a warm cache installs without downloading, so a slow
# or unreachable package mirror cannot fail it.
set -euo pipefail

if command -v ffmpeg >/dev/null 2>&1 && command -v ffprobe >/dev/null 2>&1; then
  echo "ffmpeg and ffprobe are already available."
  ffmpeg -version | head -n 1
  exit 0
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "ffmpeg/ffprobe are missing and apt-get is unavailable. Install ffmpeg before using this action." >&2
  exit 1
fi

as_root=()
if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  if ! command -v sudo >/dev/null 2>&1; then
    echo "ffmpeg/ffprobe are missing and neither root nor sudo is available for apt-get." >&2
    exit 1
  fi
  as_root=(sudo)
fi

cache="${MV_FFMPEG_PACKAGE_CACHE:-$HOME/.cache/markdown-video-ffmpeg}"
mkdir -p "$cache"

install_from_cache() {
  compgen -G "$cache/*.deb" >/dev/null || return 1
  "${as_root[@]}" apt-get install -y --no-install-recommends --no-download "$cache"/*.deb &&
    command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null
}

download_and_install() {
  local archives
  archives="$(mktemp -d)"
  mkdir -p "$archives/partial"
  local options=(
    -o Acquire::Retries=3
    -o Acquire::http::Timeout=20
    -o Acquire::https::Timeout=20
  )
  "${as_root[@]}" apt-get "${options[@]}" update
  "${as_root[@]}" apt-get "${options[@]}" -o "Dir::Cache::archives=$archives" \
    -o APT::Keep-Downloaded-Packages=true \
    install -y --no-install-recommends ffmpeg
  rm -f "$cache"/*.deb
  find "$archives" -maxdepth 1 -name '*.deb' -exec cp {} "$cache/" \;
  "${as_root[@]}" rm -rf "$archives"
}

if install_from_cache; then
  echo "Installed ffmpeg from cached packages."
else
  download_and_install
fi

ffmpeg -version | head -n 1
ffprobe -version | head -n 1
