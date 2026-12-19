#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

# shellcheck disable=SC1091
source "$SCRIPT_DIR/release.conf"

MODE="run"
DRY_RUN=0
FIREFOX_BIN="${FIREFOX_DEV_BIN:-}"
PROFILE_DIR="${FIREFOX_DEV_PROFILE:-}"
START_URL="${SERVER_HEALTH_URL%/api/docs}"

usage() {
  cat <<'EOF'
Usage: scripts/dev-addon.sh [options]
  --run              Launch Firefox Developer Edition with live-reloading add-on (default)
  --lint             Validate packaged add-on files (ADDON_FILES) with 'web-ext lint'
  --firefox <path>   Override Firefox executable (default: auto-detect Developer Edition)
  --profile <dir>    Use persistent Firefox profile directory (--keep-profile-changes)
  --url <url>        Initial tab URL (default: dashboard URL)
  --dry-run          Print planned command without running web-ext
  -h, --help         Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --run) MODE="run" ;;
    --lint) MODE="lint" ;;
    --firefox) FIREFOX_BIN="${2:?Missing path for --firefox}"; shift ;;
    --profile) PROFILE_DIR="${2:?Missing dir for --profile}"; shift ;;
    --url) START_URL="${2:?Missing URL for --url}"; shift ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

if [[ -z "$FIREFOX_BIN" ]]; then
  for candidate in firefox-developer-edition /usr/bin/firefox-developer-edition firefox-devedition firefox; do
    if command -v "$candidate" >/dev/null 2>&1; then
      FIREFOX_BIN="$(command -v "$candidate")"
      break
    elif [[ -x "$candidate" ]]; then
      FIREFOX_BIN="$candidate"
      break
    fi
  done
fi

WEB_EXT_CMD=()
if command -v web-ext >/dev/null 2>&1; then
  WEB_EXT_CMD=(web-ext)
elif command -v npx >/dev/null 2>&1; then
  WEB_EXT_CMD=(npx --yes web-ext)
else
  echo "Error: neither 'web-ext' nor 'npx' found." >&2
  exit 1
fi

if [[ "$MODE" == "lint" ]]; then
  STAGE_DIR="$(mktemp -d)"
  trap 'rm -rf "$STAGE_DIR"' EXIT
  for rel in $ADDON_FILES; do
    if [[ ! -f "$ADDON_DIR/$rel" ]]; then
      echo "Error: missing add-on file: $ADDON_DIR/$rel" >&2
      exit 1
    fi
    mkdir -p "$STAGE_DIR/$(dirname "$rel")"
    cp -a "$ADDON_DIR/$rel" "$STAGE_DIR/$rel"
  done
  CMD=("${WEB_EXT_CMD[@]}" lint --self-hosted --source-dir "$STAGE_DIR")
  if (( DRY_RUN )); then
    printf '[dry-run]'; printf ' %q' "${CMD[@]}"; printf '\n'
    exit 0
  fi
  echo "==> Linting staged add-on files ($ADDON_FILES)"
  exec "${CMD[@]}"
fi

if [[ -z "$FIREFOX_BIN" ]]; then
  echo "Error: Firefox Developer Edition (or firefox) not found. Install it or pass --firefox <bin>." >&2
  exit 1
fi

CMD=(
  "${WEB_EXT_CMD[@]}" run
  --source-dir "$ADDON_DIR"
  --firefox "$FIREFOX_BIN"
  --browser-console
  --start-url "$START_URL"
  --ignore-files
  "README.md"
  "test_yt_popup.js"
  "*.zip"
  "*.xpi"
  "addon-inspiration"
  "addon-inspiration/**"
)

if [[ -n "$PROFILE_DIR" ]]; then
  mkdir -p "$PROFILE_DIR"
  CMD+=(--firefox-profile "$PROFILE_DIR" --profile-create-if-missing --keep-profile-changes)
fi

if (( DRY_RUN )); then
  printf '[dry-run]'; printf ' %q' "${CMD[@]}"; printf '\n'
  exit 0
fi

echo "==> Starting Firefox Developer Edition ($FIREFOX_BIN) with live add-on reload"
exec "${CMD[@]}"
