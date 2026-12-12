#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DO_SERVER=0
DO_WEBSITE=0
DO_ADDON=0
DO_APK=0
APK_MODE="--release"
DRY_RUN=0
USE_ADB=0

usage() {
  cat <<'EOF'
Usage: scripts/release-all.sh [options]
  --server     Deploy backend server (Docker + DB backup + healthcheck)
  --website    Deploy web dashboard (index.html -> Caddy)
  --addon      Sign and publish Firefox add-on to update hub
  --apk        Build and publish Android release APK to update hub
  --apk-debug  Build and publish Android debug APK instead of release
  --adb        Also install built APK on connected adb device
  --all        Enable --server --website --addon --apk
  --dry-run    Print planned actions without changing remote servers
  -h, --help   Show this help
EOF
}

if [[ $# -eq 0 ]]; then
  usage
  exit 1
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --server) DO_SERVER=1 ;;
    --website) DO_WEBSITE=1 ;;
    --addon) DO_ADDON=1 ;;
    --apk) DO_APK=1; APK_MODE="--release" ;;
    --apk-debug) DO_APK=1; APK_MODE="--debug" ;;
    --adb) USE_ADB=1 ;;
    --all) DO_SERVER=1; DO_WEBSITE=1; DO_ADDON=1; DO_APK=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

DRY_FLAG=()
(( DRY_RUN )) && DRY_FLAG=(--dry-run)

if (( DO_SERVER && DO_WEBSITE )); then
  "$SCRIPT_DIR/deploy-server.sh" "${DRY_FLAG[@]}"
elif (( DO_SERVER )); then
  "$SCRIPT_DIR/deploy-server.sh" --server-only "${DRY_FLAG[@]}"
elif (( DO_WEBSITE )); then
  "$SCRIPT_DIR/deploy-server.sh" --website-only "${DRY_FLAG[@]}"
fi

if (( DO_ADDON )); then
  "$SCRIPT_DIR/publish-addon.sh" "${DRY_FLAG[@]}"
fi

if (( DO_APK )); then
  APK_ARGS=("$APK_MODE" "${DRY_FLAG[@]}")
  (( USE_ADB )) && APK_ARGS+=(--adb)
  "$SCRIPT_DIR/publish-apk.sh" "${APK_ARGS[@]}"
fi
