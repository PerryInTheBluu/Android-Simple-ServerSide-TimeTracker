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
DO_CLEAN=0
INSTALL_ADB=0
CUSTOM_APK=""
VERSION_NAME_OVERRIDE=""
VERSION_CODE_OVERRIDE=""
OUTPUT_DIR=""
DRY_RUN=0
BUMP_MODE="auto"

usage() {
  cat <<'EOF'
Usage: scripts/publish-apk.sh [options]
  --release              Build/publish release APK (default)
  --debug                Build/publish debug APK
  --clean                Run './gradlew clean' before building APK
  --skip-build           Skip Gradle build and use existing APK
  --adb                  Also run 'adb install -r' on connected device
  --apk <path>           Publish an explicit APK file
  --bump <mode>          Auto-bump version file: patch|minor|major|none (default: auto -> patch for --release builds)
  --major                Shorthand for --bump major
  --minor                Shorthand for --bump minor
  --no-bump              Shorthand for --bump none
  --version-name <ver>   Override versionName (default parsed from ANDROID_VERSION_FILE / version.properties)
  --version-code <num>   Override versionCode (default parsed from ANDROID_VERSION_FILE / version.properties)
  --output-dir <dir>     Write generated metadata/HTML (and APK copy) locally
  --dry-run              Do not bump version file permanently, run Gradle, or ssh/scp
  -h, --help             Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --release) BUILD_TYPE="release" ;;
    --debug) BUILD_TYPE="debug" ;;
    --clean) DO_CLEAN=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    --adb) INSTALL_ADB=1 ;;
    --apk) CUSTOM_APK="${2:?Missing path for --apk}"; shift ;;
    --bump) BUMP_MODE="${2:?Missing mode for --bump}"; shift ;;
    --major) BUMP_MODE="major" ;;
    --minor) BUMP_MODE="minor" ;;
    --no-bump) BUMP_MODE="none" ;;
    --version-name) VERSION_NAME_OVERRIDE="${2:?Missing value for --version-name}"; shift ;;
    --version-code) VERSION_CODE_OVERRIDE="${2:?Missing value for --version-code}"; shift ;;
    --output-dir) OUTPUT_DIR="${2:?Missing dir for --output-dir}"; shift ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

case "$BUMP_MODE" in
  auto|patch|minor|major|none) ;;
  *) echo "Error: invalid --bump mode '$BUMP_MODE' (expected auto|patch|minor|major|none)" >&2; exit 1 ;;
esac

if [[ "$BUMP_MODE" == "auto" ]]; then
  if [[ "$BUILD_TYPE" == "release" && "$SKIP_BUILD" -eq 0 && -z "$CUSTOM_APK" && -z "$VERSION_NAME_OVERRIDE" && -z "$VERSION_CODE_OVERRIDE" ]]; then
    BUMP_MODE="patch"
  else
    BUMP_MODE="none"
  fi
fi

WORK_DIR="$(mktemp -d)"
BUMPED_FILE=""
BUMP_ORIG=""
PUBLISH_OK=0
cleanup() {
  if (( ! PUBLISH_OK )) && [[ -n "$BUMPED_FILE" && -f "$BUMP_ORIG" ]]; then
    cp "$BUMP_ORIG" "$BUMPED_FILE"
    echo "Rolled back version bump in $BUMPED_FILE" >&2
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

if [[ "$BUILD_TYPE" == "debug" ]]; then
  GRADLE_TASK="$ANDROID_GRADLE_TASK_DEBUG"
  DEFAULT_APK="$ANDROID_APK_DEBUG"
else
  GRADLE_TASK="$ANDROID_GRADLE_TASK_RELEASE"
  DEFAULT_APK="$ANDROID_APK_RELEASE"
fi

APK_PATH="${CUSTOM_APK:-$DEFAULT_APK}"

VERSION_FILE="${ANDROID_VERSION_FILE:-${ANDROID_BASE_KT:-}}"
VERSION_NAME="$VERSION_NAME_OVERRIDE"
VERSION_CODE="$VERSION_CODE_OVERRIDE"

run_version_helper() {
  local action="$1"
  local mode="${2:-none}"
  python3 - "$VERSION_FILE" "$action" "$mode" <<'PY'
import re, sys

path, action, mode = sys.argv[1:4]
text = open(path, "r", encoding="utf-8").read()
is_props = path.endswith(".properties")

if is_props:
    code_pat = r"(?m)^(versionCode\s*=\s*)(\d+)\s*$"
    name_pat = r"(?m)^(versionName\s*=\s*)([^\s#]+)\s*$"
else:
    code_pat = r"(const val versionCode\s*=\s*)(\d+)"
    name_pat = r'(const val versionName\s*=\s*")([^"]+)(")'

m_code = re.search(code_pat, text)
m_name = re.search(name_pat, text)
if not m_code or not m_name:
    raise SystemExit(f"Could not parse versionCode/versionName from {path}")

old_code = int(m_code.group(2))
old_name = m_name.group(2).strip()

if action == "read":
    print(old_name)
    print(old_code)
    print(old_name)
    print(old_code)
    raise SystemExit(0)

parts = [int(p) for p in old_name.split(".")]
while len(parts) < 3:
    parts.append(0)
maj, min_, pat = parts[0], parts[1], parts[2]
if mode == "patch":
    new_name = f"{maj}.{min_}.{pat + 1}"
elif mode == "minor":
    new_name = f"{maj}.{min_ + 1}.0"
elif mode == "major":
    new_name = f"{maj + 1}.0.0"
else:
    raise SystemExit(f"Unsupported bump mode: {mode}")
new_code = old_code + 2

if action == "apply":
    updated = re.sub(code_pat, rf"\g<1>{new_code}", text, count=1)
    if is_props:
        updated = re.sub(name_pat, rf"\g<1>{new_name}", updated, count=1)
    else:
        updated = re.sub(name_pat, rf"\g<1>{new_name}\g<3>", updated, count=1)
    with open(path, "w", encoding="utf-8") as f:
        f.write(updated)

print(old_name)
print(old_code)
print(new_name)
print(new_code)
PY
}

if [[ -n "$VERSION_FILE" && -f "$VERSION_FILE" ]]; then
  if [[ "$BUMP_MODE" != "none" && -z "$VERSION_NAME" && -z "$VERSION_CODE" ]]; then
    BUMP_LINES=()
    if (( DRY_RUN )); then
      while IFS= read -r line; do
        BUMP_LINES+=("$line")
      done < <(run_version_helper "dry" "$BUMP_MODE")
      VERSION_NAME="${BUMP_LINES[2]}"
      VERSION_CODE="${BUMP_LINES[3]}"
      echo "[dry-run] Would bump Android version ($BUMP_MODE): ${BUMP_LINES[0]} (${BUMP_LINES[1]}) -> $VERSION_NAME ($VERSION_CODE)"
    else
      BUMP_ORIG="$WORK_DIR/$(basename "$VERSION_FILE").orig"
      cp "$VERSION_FILE" "$BUMP_ORIG"
      BUMPED_FILE="$VERSION_FILE"
      while IFS= read -r line; do
        BUMP_LINES+=("$line")
      done < <(run_version_helper "apply" "$BUMP_MODE")
      VERSION_NAME="${BUMP_LINES[2]}"
      VERSION_CODE="${BUMP_LINES[3]}"
      echo "==> Bumped Android version ($BUMP_MODE): ${BUMP_LINES[0]} (${BUMP_LINES[1]}) -> $VERSION_NAME ($VERSION_CODE)"
    fi
  elif [[ -z "$VERSION_NAME" || -z "$VERSION_CODE" ]]; then
    PARSED=()
    while IFS= read -r line; do
      PARSED+=("$line")
    done < <(run_version_helper "read")
    [[ -z "$VERSION_NAME" ]] && VERSION_NAME="${PARSED[0]}"
    [[ -z "$VERSION_CODE" ]] && VERSION_CODE="${PARSED[1]}"
  fi
fi

VERSION_NAME="${VERSION_NAME:-0.0.0}"
VERSION_CODE="${VERSION_CODE:-0}"

if [[ -z "$CUSTOM_APK" && "$SKIP_BUILD" -eq 0 ]]; then
  if [[ -z "${JAVA_HOME:-}" || ! -x "${JAVA_HOME}/bin/java" ]]; then
    if command -v java >/dev/null 2>&1; then
      RESOLVED_JAVA="$(readlink -f "$(command -v java)" 2>/dev/null || true)"
      if [[ -n "$RESOLVED_JAVA" && "$RESOLVED_JAVA" == */bin/java ]]; then
        export JAVA_HOME="${RESOLVED_JAVA%/bin/java}"
      fi
    fi
    if [[ -z "${JAVA_HOME:-}" || ! -x "${JAVA_HOME}/bin/java" ]] && [[ -x "/home/piusd/Projekte/projekt-resourcen/jdks/jdk21/bin/java" ]]; then
      export JAVA_HOME="/home/piusd/Projekte/projekt-resourcen/jdks/jdk21"
    fi
  fi

  GRADLE_ARGS=("$GRADLE_TASK")
  (( DO_CLEAN )) && GRADLE_ARGS=(clean "$GRADLE_TASK")
  if (( DRY_RUN )); then
    echo "[dry-run] Would run: ./gradlew ${GRADLE_ARGS[*]}"
  else
    echo "==> Building Android APK ($BUILD_TYPE): ./gradlew ${GRADLE_ARGS[*]}"
    ./gradlew "${GRADLE_ARGS[@]}"
  fi
fi

if (( ! DRY_RUN )) && [[ ! -f "$APK_PATH" ]]; then
  echo "Error: APK not found at $APK_PATH" >&2
  exit 1
fi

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
  if [[ "$BUILD_TYPE" == "release" && -n "${SERVER_SSH_HOST:-}" ]]; then
    echo "[dry-run] Would update $SERVER_SSH_HOST:/data/android_latest.json (via docker exec server-api-1)"
  fi
  exit 0
fi

echo "==> Publishing Android APK ($VERSION_NAME / $VERSION_CODE) to $UPDATES_SSH_HOST:$REMOTE_DIR/"
ssh "$UPDATES_SSH_HOST" "mkdir -p $(printf '%q' "$REMOTE_DIR")"
scp "$STAGE_DIR/$APK_FILENAME" "$UPDATES_SSH_HOST:$REMOTE_DIR/${APK_FILENAME}.tmp"
scp "$STAGE_DIR/latest.json" "$UPDATES_SSH_HOST:$REMOTE_DIR/latest.json.tmp"
scp "$STAGE_DIR/index.html" "$UPDATES_SSH_HOST:$REMOTE_DIR/index.html.tmp"
ssh "$UPDATES_SSH_HOST" "mv $(printf '%q' "$REMOTE_DIR/${APK_FILENAME}.tmp") $(printf '%q' "$REMOTE_DIR/${APK_FILENAME}") && cp $(printf '%q' "$REMOTE_DIR/${APK_FILENAME}") $(printf '%q' "$REMOTE_DIR/${LATEST_FILENAME}.tmp") && mv $(printf '%q' "$REMOTE_DIR/${LATEST_FILENAME}.tmp") $(printf '%q' "$REMOTE_DIR/${LATEST_FILENAME}") && mv $(printf '%q' "$REMOTE_DIR/latest.json.tmp") $(printf '%q' "$REMOTE_DIR/latest.json") && mv $(printf '%q' "$REMOTE_DIR/index.html.tmp") $(printf '%q' "$REMOTE_DIR/index.html") && chmod 0644 $(printf '%q' "$REMOTE_DIR/${APK_FILENAME}") $(printf '%q' "$REMOTE_DIR/${LATEST_FILENAME}") $(printf '%q' "$REMOTE_DIR/latest.json") $(printf '%q' "$REMOTE_DIR/index.html") && (id caddy >/dev/null 2>&1 && chown -R caddy:caddy $(printf '%q' "$REMOTE_DIR") || true)"
if [[ "$BUILD_TYPE" == "release" && -n "${SERVER_SSH_HOST:-}" ]]; then
  if ssh "$SERVER_SSH_HOST" "docker exec -i server-api-1 sh -c 'cat > /data/android_latest.json.tmp && mv /data/android_latest.json.tmp /data/android_latest.json'" < "$STAGE_DIR/latest.json"; then
    echo "    Updated server client version metadata on $SERVER_SSH_HOST (/data/android_latest.json)"
  else
    echo "    Warning: could not update /data/android_latest.json on $SERVER_SSH_HOST (non-fatal)" >&2
  fi
fi
PUBLISH_OK=1
echo "    Android update published: ${UPDATES_BASE_URL%/}/android/${PROJECT_SLUG}/"
