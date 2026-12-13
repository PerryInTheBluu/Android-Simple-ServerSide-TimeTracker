#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

# shellcheck disable=SC1091
source "$SCRIPT_DIR/release.conf"

LOCAL_GLOBAL_ENV="${HOMELAB_RELEASE_ENV:-$HOME/.config/homelab-release/local.env}"
[[ -f "$LOCAL_GLOBAL_ENV" ]] && { set -a; source "$LOCAL_GLOBAL_ENV"; set +a; }
[[ -f "$SCRIPT_DIR/release.local.env" ]] && { set -a; source "$SCRIPT_DIR/release.local.env"; set +a; }

BUILD_TYPE="release"
SKIP_BUILD=0
INSTALL_ADB=0
CUSTOM_APK=""
VERSION_NAME_OVERRIDE=""
VERSION_CODE_OVERRIDE=""
OUTPUT_DIR=""
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: scripts/publish-apk.sh [options]
  --release              Build/publish release APK (default)
  --debug                Build/publish debug APK
  --skip-build           Skip Gradle build and use existing APK
  --adb                  Also run 'adb install -r' on connected device
  --apk <path>           Publish an explicit APK file
  --version-name <ver>   Override versionName (default parsed from ANDROID_BASE_KT)
  --version-code <num>   Override versionCode (default parsed from ANDROID_BASE_KT)
  --output-dir <dir>     Write generated metadata/HTML (and APK copy) locally
  --dry-run              Do not run Gradle upload, or ssh/scp
  -h, --help             Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --release) BUILD_TYPE="release" ;;
    --debug) BUILD_TYPE="debug" ;;
    --skip-build) SKIP_BUILD=1 ;;
    --adb) INSTALL_ADB=1 ;;
    --apk) CUSTOM_APK="${2:?Missing path for --apk}"; shift ;;
    --version-name) VERSION_NAME_OVERRIDE="${2:?Missing value for --version-name}"; shift ;;
    --version-code) VERSION_CODE_OVERRIDE="${2:?Missing value for --version-code}"; shift ;;
    --output-dir) OUTPUT_DIR="${2:?Missing dir for --output-dir}"; shift ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

if [[ "$BUILD_TYPE" == "debug" ]]; then
  GRADLE_TASK="$ANDROID_GRADLE_TASK_DEBUG"
  DEFAULT_APK="$ANDROID_APK_DEBUG"
else
  GRADLE_TASK="$ANDROID_GRADLE_TASK_RELEASE"
  DEFAULT_APK="$ANDROID_APK_RELEASE"
fi

APK_PATH="${CUSTOM_APK:-$DEFAULT_APK}"

VERSION_NAME="$VERSION_NAME_OVERRIDE"
VERSION_CODE="$VERSION_CODE_OVERRIDE"
if [[ ( -z "$VERSION_NAME" || -z "$VERSION_CODE" ) && -n "${ANDROID_BASE_KT:-}" && -f "$ANDROID_BASE_KT" ]]; then
  PARSED=()
  while IFS= read -r line; do
    PARSED+=("$line")
  done < <(python3 -c '
import re, sys
text = open(sys.argv[1], "r", encoding="utf-8").read()
m_code = re.search(r"const val versionCode\s*=\s*(\d+)", text)
m_name = re.search(r"const val versionName\s*=\s*\"([^\"]+)\"", text)
print(m_name.group(1) if m_name else "")
print(m_code.group(1) if m_code else "")
' "$ANDROID_BASE_KT")
  [[ -z "$VERSION_NAME" ]] && VERSION_NAME="${PARSED[0]}"
  [[ -z "$VERSION_CODE" ]] && VERSION_CODE="${PARSED[1]}"
fi

VERSION_NAME="${VERSION_NAME:-0.0.0}"
VERSION_CODE="${VERSION_CODE:-0}"

if [[ -z "$CUSTOM_APK" && "$SKIP_BUILD" -eq 0 ]]; then
  if (( DRY_RUN )); then
    echo "[dry-run] Would run: ./gradlew $GRADLE_TASK"
  else
    echo "==> Building Android APK ($BUILD_TYPE): ./gradlew $GRADLE_TASK"
    ./gradlew "$GRADLE_TASK"
  fi
fi

if (( ! DRY_RUN )) && [[ ! -f "$APK_PATH" ]]; then
  echo "Error: APK not found at $APK_PATH" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

STAGE_DIR="${OUTPUT_DIR:-$WORK_DIR/out}"
mkdir -p "$STAGE_DIR"

APK_FILENAME="${PROJECT_SLUG}-${VERSION_NAME}-${BUILD_TYPE}.apk"
LATEST_FILENAME="${PROJECT_SLUG}-latest.apk"
APK_URL="${UPDATES_BASE_URL%/}/android/${PROJECT_SLUG}/${APK_FILENAME}"

if [[ -f "$APK_PATH" ]]; then
  cp "$APK_PATH" "$STAGE_DIR/$APK_FILENAME"
  APK_SHA256="$(python3 -c '
import hashlib, sys
h = hashlib.sha256()
with open(sys.argv[1], "rb") as f:
    for c in iter(lambda: f.read(65536), b""):
        h.update(c)
print(h.hexdigest())
' "$STAGE_DIR/$APK_FILENAME")"
else
  APK_SHA256="DRY_RUN_PLACEHOLDER_NO_APK_BUILT"
fi

python3 - "$STAGE_DIR/latest.json" "$STAGE_DIR/index.html" "$PROJECT_SLUG" "${PROJECT_NAME:-$PROJECT_SLUG}" "$BUILD_TYPE" "$VERSION_NAME" "$VERSION_CODE" "$APK_FILENAME" "$APK_URL" "$APK_SHA256" <<'PY'
import html, json, sys
from datetime import datetime, timezone

(
    out_json,
    out_html,
    slug,
    name,
    build_type,
    ver_name,
    ver_code,
    filename,
    apk_url,
    sha256,
) = sys.argv[1:11]

published_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
meta = {
    "project": slug,
    "name": name,
    "buildType": build_type,
    "versionName": ver_name,
    "versionCode": int(ver_code) if ver_code.isdigit() else ver_code,
    "filename": filename,
    "apkUrl": apk_url,
    "sha256": sha256,
    "publishedAt": published_at,
}
with open(out_json, "w", encoding="utf-8") as f:
    json.dump(meta, f, indent=2)
    f.write("\n")

safe_name = html.escape(name)
safe_ver = html.escape(ver_name)
safe_code = html.escape(str(ver_code))
safe_file = html.escape(filename)
safe_sha = html.escape(sha256)
safe_date = html.escape(published_at)

# Minimal HTML page intentionally compatible with Obtainium HTML source scraping.
page = f"""<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <title>{safe_name} Android Downloads</title>
</head>
<body>
  <h1>{safe_name} ({safe_ver})</h1>
  <p>Version {safe_ver} (Code {safe_code}, {html.escape(build_type)}) &middot; {safe_date}</p>
  <p><a href="{safe_file}">{safe_file}</a></p>
  <p><code>sha256:{safe_sha}</code></p>
  <p><small>Obtainium Version extraction RegEx: <code>timetracker-([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)-release\\.apk</code> (Match-Gruppe <code>1</code>)</small></p>
</body>
</html>
"""
with open(out_html, "w", encoding="utf-8") as f:
    f.write(page)
PY

if (( INSTALL_ADB )); then
  if (( DRY_RUN )); then
    echo "[dry-run] Would run: adb install -r $APK_PATH"
  else
    echo "==> Installing APK via adb install -r"
    adb install -r "$APK_PATH"
  fi
fi

REMOTE_DIR="${UPDATES_WEBROOT%/}/android/${PROJECT_SLUG}"

if (( DRY_RUN )); then
  echo "[dry-run] Generated latest.json and index.html in $STAGE_DIR"
  echo "[dry-run] Would upload $APK_FILENAME, $LATEST_FILENAME, latest.json, index.html to $UPDATES_SSH_HOST:$REMOTE_DIR/"
  exit 0
fi

echo "==> Publishing Android APK ($VERSION_NAME / $VERSION_CODE) to $UPDATES_SSH_HOST:$REMOTE_DIR/"
ssh "$UPDATES_SSH_HOST" "mkdir -p $(printf '%q' "$REMOTE_DIR")"
scp "$STAGE_DIR/$APK_FILENAME" "$UPDATES_SSH_HOST:$REMOTE_DIR/${APK_FILENAME}.tmp"
scp "$STAGE_DIR/latest.json" "$UPDATES_SSH_HOST:$REMOTE_DIR/latest.json.tmp"
scp "$STAGE_DIR/index.html" "$UPDATES_SSH_HOST:$REMOTE_DIR/index.html.tmp"
ssh "$UPDATES_SSH_HOST" "mv $(printf '%q' "$REMOTE_DIR/${APK_FILENAME}.tmp") $(printf '%q' "$REMOTE_DIR/${APK_FILENAME}") && cp $(printf '%q' "$REMOTE_DIR/${APK_FILENAME}") $(printf '%q' "$REMOTE_DIR/${LATEST_FILENAME}.tmp") && mv $(printf '%q' "$REMOTE_DIR/${LATEST_FILENAME}.tmp") $(printf '%q' "$REMOTE_DIR/${LATEST_FILENAME}") && mv $(printf '%q' "$REMOTE_DIR/latest.json.tmp") $(printf '%q' "$REMOTE_DIR/latest.json") && mv $(printf '%q' "$REMOTE_DIR/index.html.tmp") $(printf '%q' "$REMOTE_DIR/index.html") && chmod 0644 $(printf '%q' "$REMOTE_DIR/${APK_FILENAME}") $(printf '%q' "$REMOTE_DIR/${LATEST_FILENAME}") $(printf '%q' "$REMOTE_DIR/latest.json") $(printf '%q' "$REMOTE_DIR/index.html") && (id caddy >/dev/null 2>&1 && chown -R caddy:caddy $(printf '%q' "$REMOTE_DIR") || true)"
echo "    Android update published: ${UPDATES_BASE_URL%/}/android/${PROJECT_SLUG}/"
