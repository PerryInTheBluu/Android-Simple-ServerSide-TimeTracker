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

DO_SERVER=0
DO_WEBSITE=0
DO_ADDON=0
DO_APK=0
DO_CHANGED=0
DO_CLEAN=0
ALLOW_DIRTY=0
NO_COMMIT=0
NO_PUSH=0
APK_MODE="--release"
DRY_RUN=0
USE_ADB=0
BUMP_FLAG=()

usage() {
  cat <<'EOF'
Usage: scripts/release-all.sh [options]
  --server       Deploy backend server (Docker + DB backup + healthcheck)
  --website      Deploy web dashboard (index.html -> Caddy)
  --addon        Sign and publish Firefox add-on to update hub (auto-bumps patch by default)
  --apk          Build and publish Android release APK to update hub (auto-bumps patch by default)
  --apk-debug    Build and publish Android debug APK instead of release
  --changed      Auto-detect changed components since last 'chore(release):' commit + working tree
  --clean        Pass --clean to publish-apk.sh (clean Gradle build before assembling APK)
  --adb          Also install built APK on connected adb device
  --bump <m>     Forward --bump <patch|minor|major|none> to addon/apk scripts
  --major        Forward --major to addon/apk scripts (keep max. 1 major/day)
  --minor        Forward --minor to addon/apk scripts
  --no-bump      Forward --no-bump to addon/apk scripts
  --no-commit    Skip automatic commit & push of bumped version files
  --no-push      Commit bumped version files locally without pushing
  --allow-dirty  Allow --server even if server/ has uncommitted local changes or unpushed commits
  --all          Enable --server --website --addon --apk
  --dry-run      Print planned actions without changing remote servers, locks, or version files
  -h, --help     Show this help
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
    --changed) DO_CHANGED=1 ;;
    --clean) DO_CLEAN=1 ;;
    --adb) USE_ADB=1 ;;
    --bump) BUMP_FLAG=(--bump "${2:?Missing mode for --bump}"); shift ;;
    --major) BUMP_FLAG=(--major) ;;
    --minor) BUMP_FLAG=(--minor) ;;
    --no-bump) BUMP_FLAG=(--no-bump) ;;
    --no-commit) NO_COMMIT=1 ;;
    --no-push) NO_PUSH=1 ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    --all) DO_SERVER=1; DO_WEBSITE=1; DO_ADDON=1; DO_APK=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

read_addon_version() {
  python3 -c '
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    print(str(json.load(f).get("version", "")).strip())
' "$ADDON_DIR/manifest.json"
}

read_android_version() {
  local ver_file="${ANDROID_VERSION_FILE:-version.properties}"
  python3 -c '
import re, sys
text = open(sys.argv[1], "r", encoding="utf-8").read()
is_props = sys.argv[1].endswith(".properties")
code_pat = r"(?m)^versionCode\s*=\s*(\d+)\s*$" if is_props else r"const val versionCode\s*=\s*(\d+)"
name_pat = r"(?m)^versionName\s*=\s*([^\s#]+)\s*$" if is_props else r"const val versionName\s*=\s*\"([^\"]+)\""
mc = re.search(code_pat, text)
mn = re.search(name_pat, text)
if not mc or not mn:
    raise SystemExit(1)
print(mn.group(1).strip())
print(mc.group(1).strip())
' "$ver_file"
}

bump_preview() {
  local ver="$1"
  local mode="$2"
  python3 - "$ver" "$mode" <<'PY'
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

effective_bump_mode() {
  if [[ ${#BUMP_FLAG[@]} -eq 0 ]]; then
    echo "patch"
  elif [[ "${BUMP_FLAG[0]}" == "--no-bump" ]]; then
    echo "none"
  elif [[ "${BUMP_FLAG[0]}" == "--major" ]]; then
    echo "major"
  elif [[ "${BUMP_FLAG[0]}" == "--minor" ]]; then
    echo "minor"
  elif [[ "${BUMP_FLAG[0]}" == "--bump" ]]; then
    echo "${BUMP_FLAG[1]:-patch}"
  else
    echo "patch"
  fi
}

detect_changed_targets() {
  local base_ref=""
  base_ref="$(git log -n 1 --format=%H --grep='^chore(release):' 2>/dev/null || true)"
  if [[ -z "$base_ref" ]]; then
    base_ref="$(git rev-parse --verify --quiet '@{u}' 2>/dev/null || true)"
  fi

  local changed_paths=""
  if [[ -n "$base_ref" ]]; then
    changed_paths+="$(git diff --name-only "$base_ref" HEAD 2>/dev/null || true)"$'\n'
  fi
  changed_paths+="$(git diff --name-only HEAD 2>/dev/null || true)"$'\n'
  changed_paths+="$(git ls-files --others --exclude-standard 2>/dev/null || true)"

  local path
  while IFS= read -r path; do
    [[ -z "$path" ]] && continue
    case "$path" in
      server/*) DO_SERVER=1 ;;
      website/*) DO_WEBSITE=1 ;;
      firefox-addon/*) DO_ADDON=1 ;;
      app/*|buildSrc/*|core/*|data_local/*|data_sync/*|domain/*|features/*|navigation/*|resources/*|wear/*|wear_api/*|gradle/*|build.gradle.kts|settings.gradle.kts|gradle.properties)
        DO_APK=1
        ;;
    esac
  done <<< "$changed_paths"

  local base_label="${base_ref:-working-tree}"
  if [[ ${#base_label} -ge 10 ]]; then
    base_label="${base_label:0:9}"
  fi
  echo "==> --changed (base: $base_label): server=$DO_SERVER website=$DO_WEBSITE addon=$DO_ADDON apk=$DO_APK"
}

if (( DO_CHANGED )); then
  detect_changed_targets
  if (( ! DO_SERVER && ! DO_WEBSITE && ! DO_ADDON && ! DO_APK )); then
    echo "==> No changed release components detected. Nothing to publish."
    exit 0
  fi
fi

# Acquire exclusive release lock for non-dry-run executions so concurrent builds cannot corrupt KSP/Gradle caches or version files.
LOCK_FILE="/tmp/${PROJECT_SLUG}-release.lock"
if (( ! DRY_RUN )); then
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then
    echo "Error: another release process is already running (lock: $LOCK_FILE)." >&2
    exit 1
  fi
fi

# Server safety preflight: deploy-server.sh runs 'git pull' on the server, so server/ changes must be committed & pushed first.
if (( DO_SERVER && ! DRY_RUN && ! ALLOW_DIRTY )); then
  if [[ -n "$(git status --porcelain -- server/ 2>/dev/null || true)" ]]; then
    echo "Error: uncommitted changes detected in server/. Commit & push first (or pass --allow-dirty) because --server pulls from git." >&2
    exit 1
  fi
  if git rev-parse --verify --quiet '@{u}' >/dev/null 2>&1; then
    AHEAD_COUNT="$(git rev-list --count '@{u}..HEAD' 2>/dev/null || echo 0)"
    if [[ "$AHEAD_COUNT" -gt 0 ]]; then
      echo "Error: branch has $AHEAD_COUNT unpushed commit(s); push first (or pass --allow-dirty) so --server deploys current code." >&2
      exit 1
    fi
  fi
fi

DRY_FLAG=()
(( DRY_RUN )) && DRY_FLAG=(--dry-run)

BEFORE_ADDON_VERSION=""
[[ -f "$ADDON_DIR/manifest.json" ]] && BEFORE_ADDON_VERSION="$(read_addon_version 2>/dev/null || true)"

ANDROID_VER_FILE="${ANDROID_VERSION_FILE:-version.properties}"
BEFORE_APK_NAME=""
BEFORE_APK_CODE=""
if [[ -f "$ANDROID_VER_FILE" ]]; then
  mapfile -t BEFORE_APK_PARSED < <(read_android_version 2>/dev/null || true)
  BEFORE_APK_NAME="${BEFORE_APK_PARSED[0]:-}"
  BEFORE_APK_CODE="${BEFORE_APK_PARSED[1]:-}"
fi

if (( DO_SERVER && DO_WEBSITE )); then
  "$SCRIPT_DIR/deploy-server.sh" "${DRY_FLAG[@]}"
elif (( DO_SERVER )); then
  "$SCRIPT_DIR/deploy-server.sh" --server-only "${DRY_FLAG[@]}"
elif (( DO_WEBSITE )); then
  "$SCRIPT_DIR/deploy-server.sh" --website-only "${DRY_FLAG[@]}"
fi

if (( DO_ADDON )); then
  ADDON_ARGS=("${DRY_FLAG[@]}")
  [[ ${#BUMP_FLAG[@]} -gt 0 ]] && ADDON_ARGS+=("${BUMP_FLAG[@]}")
  "$SCRIPT_DIR/publish-addon.sh" "${ADDON_ARGS[@]}"
fi

if (( DO_APK )); then
  APK_ARGS=("$APK_MODE" "${DRY_FLAG[@]}")
  (( DO_CLEAN )) && APK_ARGS+=(--clean)
  (( USE_ADB )) && APK_ARGS+=(--adb)
  [[ ${#BUMP_FLAG[@]} -gt 0 ]] && APK_ARGS+=("${BUMP_FLAG[@]}")
  "$SCRIPT_DIR/publish-apk.sh" "${APK_ARGS[@]}"
fi

# Resolve git remote & target branch from tracking config (fallback: origin + GIT_BRANCH).
UPSTREAM_REF="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)"
if [[ -n "$UPSTREAM_REF" && "$UPSTREAM_REF" == */* ]]; then
  UPSTREAM_REMOTE="${UPSTREAM_REF%%/*}"
  UPSTREAM_BRANCH="${UPSTREAM_REF#*/}"
else
  UPSTREAM_REMOTE="origin"
  UPSTREAM_BRANCH="${GIT_BRANCH:-main}"
fi

COMMIT_FILES=()
RELEASE_PARTS=()
EFFECTIVE_BUMP="$(effective_bump_mode)"

if (( DRY_RUN )); then
  if (( DO_ADDON )) && [[ "$EFFECTIVE_BUMP" != "none" && -n "$BEFORE_ADDON_VERSION" ]]; then
    NEXT_ADDON="$(bump_preview "$BEFORE_ADDON_VERSION" "$EFFECTIVE_BUMP")"
    COMMIT_FILES+=("$ADDON_DIR/manifest.json")
    RELEASE_PARTS+=("addon $NEXT_ADDON")
  fi
  if (( DO_APK )) && [[ "$APK_MODE" == "--release" && "$EFFECTIVE_BUMP" != "none" && -n "$BEFORE_APK_NAME" && -n "$BEFORE_APK_CODE" ]]; then
    NEXT_APK_NAME="$(bump_preview "$BEFORE_APK_NAME" "$EFFECTIVE_BUMP")"
    NEXT_APK_CODE="$((BEFORE_APK_CODE + 2))"
    COMMIT_FILES+=("$ANDROID_VER_FILE")
    RELEASE_PARTS+=("apk $NEXT_APK_NAME ($NEXT_APK_CODE)")
  fi

  if (( ! NO_COMMIT && ${#COMMIT_FILES[@]} > 0 )); then
    PARTS_JOINED="$(printf '%s, ' "${RELEASE_PARTS[@]}")"
    PARTS_JOINED="${PARTS_JOINED%, }"
    COMMIT_MSG="chore(release): ${PROJECT_NAME:-$PROJECT_SLUG} — ${PARTS_JOINED}"
    echo "[dry-run] Would commit only (${COMMIT_FILES[*]}) with message: \"$COMMIT_MSG\""
    if (( ! NO_PUSH )); then
      echo "[dry-run] Would push HEAD to $UPSTREAM_REMOTE/$UPSTREAM_BRANCH"
    fi
  fi
elif (( ! NO_COMMIT )); then
  if (( DO_ADDON )) && [[ -f "$ADDON_DIR/manifest.json" ]] && ! git diff --quiet -- "$ADDON_DIR/manifest.json"; then
    AFTER_ADDON_VERSION="$(read_addon_version 2>/dev/null || true)"
    COMMIT_FILES+=("$ADDON_DIR/manifest.json")
    RELEASE_PARTS+=("addon ${AFTER_ADDON_VERSION:-$BEFORE_ADDON_VERSION}")
  fi
  if (( DO_APK )) && [[ -f "$ANDROID_VER_FILE" ]] && ! git diff --quiet -- "$ANDROID_VER_FILE"; then
    mapfile -t AFTER_APK_PARSED < <(read_android_version 2>/dev/null || true)
    AFTER_APK_NAME="${AFTER_APK_PARSED[0]:-$BEFORE_APK_NAME}"
    AFTER_APK_CODE="${AFTER_APK_PARSED[1]:-$BEFORE_APK_CODE}"
    COMMIT_FILES+=("$ANDROID_VER_FILE")
    RELEASE_PARTS+=("apk ${AFTER_APK_NAME} (${AFTER_APK_CODE})")
  fi

  if [[ ${#COMMIT_FILES[@]} -gt 0 ]]; then
    PARTS_JOINED="$(printf '%s, ' "${RELEASE_PARTS[@]}")"
    PARTS_JOINED="${PARTS_JOINED%, }"
    COMMIT_MSG="chore(release): ${PROJECT_NAME:-$PROJECT_SLUG} — ${PARTS_JOINED}"
    echo "==> Committing bumped version file(s): ${COMMIT_FILES[*]}"
    # Commit ONLY the bumped version files so unrelated local edits can never leak into the release commit.
    git commit --only -m "$COMMIT_MSG" -- "${COMMIT_FILES[@]}"
    if (( ! NO_PUSH )); then
      echo "==> Pushing HEAD to $UPSTREAM_REMOTE/$UPSTREAM_BRANCH"
      git push "$UPSTREAM_REMOTE" "HEAD:$UPSTREAM_BRANCH"
    fi
  fi
fi
