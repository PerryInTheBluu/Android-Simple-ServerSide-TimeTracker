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

AMO_ENV_FILE="${AMO_ENV_FILE:-$HOME/.config/homelab-release/amo.env}"
if [[ -f "$AMO_ENV_FILE" ]]; then
  AMO_MODE="$(stat -c '%a' "$AMO_ENV_FILE" 2>/dev/null || true)"
  if [[ -n "$AMO_MODE" && "$AMO_MODE" != "600" && "$AMO_MODE" != "400" ]]; then
    echo "Warning: $AMO_ENV_FILE permissions are $AMO_MODE (recommended: chmod 600 $AMO_ENV_FILE)" >&2
  fi
  set -a
  # shellcheck disable=SC1090
  source "$AMO_ENV_FILE"
  set +a
fi

DRY_RUN=0
PACKAGE_ONLY=0
SIGNED_XPI=""
OUTPUT_DIR=""
BUMP_MODE="auto"

usage() {
  cat <<'EOF'
Usage: scripts/publish-addon.sh [options]
  --package-only       Build unsigned local .zip package in ADDON_DIR and exit
  --xpi <path>         Use an already signed .xpi instead of calling web-ext sign
  --bump <mode>        Auto-bump manifest.json version: patch|minor|major|none (default: auto -> patch when publishing;
                       on AMO 409 "version already exists" the patch version is auto-incremented and signing retried)
  --major              Shorthand for --bump major
  --minor              Shorthand for --bump minor
  --no-bump            Shorthand for --bump none
  --output-dir <dir>   Write generated .xpi and updates.json to local directory
  --dry-run            Do not bump manifest.json permanently, call AMO, or upload via ssh/scp
  -h, --help           Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --package-only) PACKAGE_ONLY=1 ;;
    --xpi) SIGNED_XPI="${2:?Missing path for --xpi}"; shift ;;
    --bump) BUMP_MODE="${2:?Missing mode for --bump}"; shift ;;
    --major) BUMP_MODE="major" ;;
    --minor) BUMP_MODE="minor" ;;
    --no-bump) BUMP_MODE="none" ;;
    --output-dir) OUTPUT_DIR="${2:?Missing directory for --output-dir}"; shift ;;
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
  if (( PACKAGE_ONLY )) || [[ -n "$SIGNED_XPI" ]]; then
    BUMP_MODE="none"
  else
    BUMP_MODE="patch"
  fi
fi

MANIFEST_PATH="$ADDON_DIR/manifest.json"
if [[ ! -f "$MANIFEST_PATH" ]]; then
  echo "Error: manifest not found at $MANIFEST_PATH" >&2
  exit 1
fi

manifest_version() {
  python3 -c '
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    print(str(json.load(f).get("version", "")).strip())
' "$1"
}

set_manifest_version() {
  python3 - "$1" "$2" <<'PY'
import json, sys
path, new_ver = sys.argv[1], sys.argv[2]
with open(path, "r", encoding="utf-8") as f:
    m = json.load(f)
m["version"] = new_ver
with open(path, "w", encoding="utf-8") as f:
    json.dump(m, f, indent=2, ensure_ascii=False)
    f.write("\n")
PY
}

bump_version_str() {
  python3 - "$1" "$2" <<'PY'
import sys
ver, mode = sys.argv[1:3]
parts = [int(p) for p in ver.split(".")]
while len(parts) < 3:
    parts.append(0)
maj, min_, pat = parts[0], parts[1], parts[2]
if mode == "patch":
    print(f"{maj}.{min_}.{pat + 1}")
elif mode == "minor":
    print(f"{maj}.{min_ + 1}.0")
elif mode == "major":
    print(f"{maj + 1}.0.0")
else:
    print(ver)
PY
}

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

OVERRIDDEN_VERSION=""
if [[ "$BUMP_MODE" != "none" ]]; then
  if (( DRY_RUN )); then
    BUMP_INFO=()
    while IFS= read -r line; do
      BUMP_INFO+=("$line")
    done < <(python3 - "$MANIFEST_PATH" "$BUMP_MODE" <<'PY'
import json, sys

path, mode = sys.argv[1:3]
with open(path, "r", encoding="utf-8") as f:
    m = json.load(f)
old_ver = str(m.get("version", "")).strip()
if not old_ver:
    raise SystemExit(f"Missing version in {path}")
parts = [int(p) for p in old_ver.split(".")]
while len(parts) < 3:
    parts.append(0)
maj, min_, pat = parts[0], parts[1], parts[2]
if mode == "patch":
    new_ver = f"{maj}.{min_}.{pat + 1}"
elif mode == "minor":
    new_ver = f"{maj}.{min_ + 1}.0"
elif mode == "major":
    new_ver = f"{maj + 1}.0.0"
else:
    raise SystemExit(f"Unsupported bump mode: {mode}")
print(old_ver)
print(new_ver)
PY
)
    OVERRIDDEN_VERSION="${BUMP_INFO[1]}"
    echo "[dry-run] Would bump add-on version ($BUMP_MODE): ${BUMP_INFO[0]} -> $OVERRIDDEN_VERSION"
  else
    BUMP_ORIG="$WORK_DIR/manifest.json.orig"
    cp "$MANIFEST_PATH" "$BUMP_ORIG"
    BUMPED_FILE="$MANIFEST_PATH"
    OLD_VER="$(manifest_version "$MANIFEST_PATH")"
    if [[ -z "$OLD_VER" ]]; then
      echo "Error: missing version in $MANIFEST_PATH" >&2
      exit 1
    fi
    NEW_VER="$(bump_version_str "$OLD_VER" "$BUMP_MODE")"
    set_manifest_version "$MANIFEST_PATH" "$NEW_VER"
    echo "==> Bumped add-on version ($BUMP_MODE): $OLD_VER -> $NEW_VER"
  fi
fi

META_LINES=()
while IFS= read -r line; do
  META_LINES+=("$line")
done < <(python3 -c '
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    m = json.load(f)
gecko = m.get("browser_specific_settings", {}).get("gecko", {})
android = m.get("browser_specific_settings", {}).get("gecko_android", {})
print(m.get("version", ""))
print(gecko.get("id", ""))
print(gecko.get("strict_min_version", ""))
print(android.get("strict_min_version", ""))
' "$MANIFEST_PATH")

ADDON_VERSION="${OVERRIDDEN_VERSION:-${META_LINES[0]}}"
ADDON_ID="${META_LINES[1]}"
GECKO_MIN="${META_LINES[2]}"
ANDROID_MIN="${META_LINES[3]}"

if [[ -z "$ADDON_VERSION" || -z "$ADDON_ID" ]]; then
  echo "Error: manifest.json must define version and browser_specific_settings.gecko.id" >&2
  exit 1
fi

PACKAGE_PREFIX="${ADDON_PACKAGE_PREFIX:-$PROJECT_SLUG}"
ZIP_PATH="$ADDON_DIR/${PACKAGE_PREFIX}-${ADDON_VERSION}.zip"

build_zip() {
  local target_zip="$1"
  python3 - "$ADDON_DIR" "$target_zip" "$ADDON_FILES" <<'PY'
import os, sys, zipfile
addon_dir, out_zip, files_raw = sys.argv[1], sys.argv[2], sys.argv[3]
files = files_raw.split()
with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for rel in files:
        full = os.path.join(addon_dir, rel)
        if not os.path.isfile(full):
            raise SystemExit(f"Missing add-on file: {full}")
        zf.write(full, arcname=rel)
PY
}

if (( PACKAGE_ONLY )); then
  build_zip "$ZIP_PATH"
  PUBLISH_OK=1
  echo "Built unsigned local package: $ZIP_PATH"
  exit 0
fi

XPI_FILENAME="${PACKAGE_PREFIX}-${ADDON_VERSION}.xpi"
STAGE_DIR="${OUTPUT_DIR:-$WORK_DIR/out}"
mkdir -p "$STAGE_DIR"

if [[ -n "$SIGNED_XPI" ]]; then
  if [[ ! -f "$SIGNED_XPI" ]]; then
    echo "Error: signed XPI not found: $SIGNED_XPI" >&2
    exit 1
  fi
  cp "$SIGNED_XPI" "$STAGE_DIR/$XPI_FILENAME"
elif (( DRY_RUN )); then
  echo "[dry-run] Would sign $ADDON_DIR via: npx/web-ext sign --channel=unlisted"
  build_zip "$STAGE_DIR/$XPI_FILENAME"
else
  if [[ -z "${WEB_EXT_API_KEY:-}" || -z "${WEB_EXT_API_SECRET:-}" ]]; then
    echo "Error: WEB_EXT_API_KEY and WEB_EXT_API_SECRET must be set (e.g. in $AMO_ENV_FILE) or pass --xpi <file>" >&2
    exit 1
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

  STAGE_SRC="$WORK_DIR/src"
  mkdir -p "$STAGE_SRC"
  for rel in $ADDON_FILES; do
    cp -a "$ADDON_DIR/$rel" "$STAGE_SRC/$rel"
  done
  ARTIFACTS_DIR="$WORK_DIR/artifacts"
  mkdir -p "$ARTIFACTS_DIR"

  export WEB_EXT_API_KEY WEB_EXT_API_SECRET

  echo "==> Signing $ADDON_ID v$ADDON_VERSION via AMO (unlisted)"
  redact_stream() {
    python3 -u -c '
import io, os, sys

key = os.environ.get("WEB_EXT_API_KEY", "")
sec = os.environ.get("WEB_EXT_API_SECRET", "")
stdin = io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8", errors="replace")
for line in stdin:
    if key:
        line = line.replace(key, "[REDACTED_API_KEY]")
    if sec:
        line = line.replace(sec, "[REDACTED_API_SECRET]")
    sys.stdout.write(line)
    sys.stdout.flush()
'
  }
  sign_once() {
    "${WEB_EXT_CMD[@]}" sign \
      --source-dir "$STAGE_SRC" \
      --artifacts-dir "$ARTIFACTS_DIR" \
      --channel unlisted 2>&1
  }

  # AMO rejects re-using an already uploaded version (409 "already exists").
  # When that happens, bump the patch version again and retry, so a stale
  # local manifest after an earlier partially-failed release cannot wedge the pipeline.
  SIGN_ATTEMPTS=0
  MAX_SIGN_ATTEMPTS=8
  while :; do
    SIGN_ATTEMPTS=$((SIGN_ATTEMPTS + 1))
    set +e
    SIGN_OUTPUT="$(sign_once)"
    SIGN_RC=$?
    set -e
    if (( SIGN_RC == 0 )); then
      printf '%s\n' "$SIGN_OUTPUT" | redact_stream
      break
    fi
    if [[ "$SIGN_OUTPUT" == *"already exists"* ]] && [[ "$BUMP_MODE" != "none" ]] && (( SIGN_ATTEMPTS < MAX_SIGN_ATTEMPTS )); then
      OLD_VER="$(manifest_version "$MANIFEST_PATH")"
      NEW_VER="$(bump_version_str "$OLD_VER" "patch")"
      set_manifest_version "$MANIFEST_PATH" "$NEW_VER"
      set_manifest_version "$STAGE_SRC/manifest.json" "$NEW_VER"
      ADDON_VERSION="$NEW_VER"
      XPI_FILENAME="${PACKAGE_PREFIX}-${ADDON_VERSION}.xpi"
      echo "==> AMO 409: version $OLD_VER already exists - bumped to $NEW_VER, retrying (attempt $((SIGN_ATTEMPTS + 1)))"
      rm -f "$ARTIFACTS_DIR"/*.xpi 2>/dev/null || true
      continue
    fi
    printf '%s\n' "$SIGN_OUTPUT" | redact_stream
    exit 1
  done

  PRODUCED_XPI="$(find "$ARTIFACTS_DIR" -maxdepth 1 -type f -name '*.xpi' | head -n 1 || true)"
  if [[ -z "$PRODUCED_XPI" ]]; then
    echo "Error: web-ext sign finished without producing an .xpi in $ARTIFACTS_DIR" >&2
    exit 1
  fi
  cp "$PRODUCED_XPI" "$STAGE_DIR/$XPI_FILENAME"
fi

XPI_URL="${UPDATES_BASE_URL%/}/firefox/${PROJECT_SLUG}/${XPI_FILENAME}"
UPDATES_JSON="$STAGE_DIR/updates.json"

python3 - "$STAGE_DIR/$XPI_FILENAME" "$UPDATES_JSON" "$ADDON_ID" "$ADDON_VERSION" "$XPI_URL" "$GECKO_MIN" "$ANDROID_MIN" <<'PY'
import hashlib, json, sys

xpi_path, out_json, addon_id, version, update_link, gecko_min, android_min = sys.argv[1:8]
h = hashlib.sha256()
with open(xpi_path, "rb") as f:
    for chunk in iter(lambda: f.read(65536), b""):
        h.update(chunk)
digest = h.hexdigest()

applications = {}
if gecko_min:
    applications["gecko"] = {"strict_min_version": gecko_min}
if android_min:
    applications["gecko_android"] = {"strict_min_version": android_min}

entry = {
    "version": version,
    "update_link": update_link,
    "update_hash": f"sha256:{digest}",
}
if applications:
    entry["applications"] = applications

payload = {
    "addons": {
        addon_id: {
            "updates": [entry]
        }
    }
}
with open(out_json, "w", encoding="utf-8") as f:
    json.dump(payload, f, indent=2)
    f.write("\n")
PY

REMOTE_DIR="${UPDATES_WEBROOT%/}/firefox/${PROJECT_SLUG}"

if (( DRY_RUN )); then
  echo "[dry-run] Generated manifest: $UPDATES_JSON"
  echo "[dry-run] Would upload $XPI_FILENAME and updates.json to $UPDATES_SSH_HOST:$REMOTE_DIR/"
  exit 0
fi

echo "==> Publishing $XPI_FILENAME and updates.json to $UPDATES_SSH_HOST:$REMOTE_DIR/"
ssh "$UPDATES_SSH_HOST" "mkdir -p $(printf '%q' "$REMOTE_DIR")"
scp "$STAGE_DIR/$XPI_FILENAME" "$UPDATES_SSH_HOST:$REMOTE_DIR/${XPI_FILENAME}.tmp"
scp "$UPDATES_JSON" "$UPDATES_SSH_HOST:$REMOTE_DIR/updates.json.tmp"
ssh "$UPDATES_SSH_HOST" "mv $(printf '%q' "$REMOTE_DIR/${XPI_FILENAME}.tmp") $(printf '%q' "$REMOTE_DIR/${XPI_FILENAME}") && mv $(printf '%q' "$REMOTE_DIR/updates.json.tmp") $(printf '%q' "$REMOTE_DIR/updates.json") && chmod 0644 $(printf '%q' "$REMOTE_DIR/${XPI_FILENAME}") $(printf '%q' "$REMOTE_DIR/updates.json") && (id caddy >/dev/null 2>&1 && chown -R caddy:caddy $(printf '%q' "$REMOTE_DIR") || true)"
PUBLISH_OK=1
echo "    Firefox add-on published: ${UPDATES_BASE_URL%/}/firefox/${PROJECT_SLUG}/updates.json"
