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

DRY_RUN=0
DO_SERVER=1
DO_WEBSITE=1
SKIP_BACKUP=0

usage() {
  cat <<'EOF'
Usage: scripts/deploy-server.sh [options]
  --server-only    Deploy only the backend Docker stack + DB backup
  --website-only   Deploy only the static web dashboard to Caddy
  --skip-backup    Skip pre-deploy PostgreSQL backup on the server
  --dry-run        Print planned commands without modifying remote hosts
  -h, --help       Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --server-only) DO_SERVER=1; DO_WEBSITE=0 ;;
    --website-only) DO_SERVER=0; DO_WEBSITE=1 ;;
    --skip-backup) SKIP_BACKUP=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
  shift
done

run_cmd() {
  if (( DRY_RUN )); then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

if (( DO_SERVER )); then
  echo "==> Deploying server ($PROJECT_SLUG) to $SERVER_SSH_HOST"
  REMOTE_STEPS="git fetch origin && git checkout $(printf '%q' "$GIT_BRANCH") && git pull --ff-only origin $(printf '%q' "$GIT_BRANCH")"
  if (( ! SKIP_BACKUP )); then
    REMOTE_STEPS+=" && ./server/backup.sh"
  fi
  REMOTE_STEPS+=" && cd server && docker compose up -d --build"

  run_cmd ssh "$SERVER_SSH_HOST" "cd $(printf '%q' "$SERVER_REPO_DIR") && $REMOTE_STEPS"

  if (( DRY_RUN )); then
    echo "[dry-run] Would poll health URL: $SERVER_HEALTH_URL"
  else
    echo "==> Checking server health: $SERVER_HEALTH_URL"
    ok=0
    for _ in $(seq 1 15); do
      if curl -fsS --max-time 5 "$SERVER_HEALTH_URL" >/dev/null 2>&1; then
        ok=1
        break
      fi
      sleep 2
    done
    if (( ! ok )); then
      echo "Error: health check failed for $SERVER_HEALTH_URL" >&2
      exit 1
    fi
    echo "    Health check OK."
  fi
fi

if (( DO_WEBSITE )); then
  if [[ ! -f "$WEBSITE_SRC" ]]; then
    echo "Error: website source not found: $WEBSITE_SRC" >&2
    exit 1
  fi
  echo "==> Deploying website ($WEBSITE_SRC) to $WEBSITE_SSH_HOST:$WEBSITE_TARGET_DIR"
  run_cmd ssh "$WEBSITE_SSH_HOST" "mkdir -p $(printf '%q' "$WEBSITE_TARGET_DIR")"
  run_cmd scp "$WEBSITE_SRC" "$WEBSITE_SSH_HOST:$WEBSITE_TARGET_DIR/index.html.tmp"
  run_cmd ssh "$WEBSITE_SSH_HOST" "mv $(printf '%q' "$WEBSITE_TARGET_DIR/index.html.tmp") $(printf '%q' "$WEBSITE_TARGET_DIR/index.html") && chmod 0644 $(printf '%q' "$WEBSITE_TARGET_DIR/index.html") && (id caddy >/dev/null 2>&1 && chown -R caddy:caddy $(printf '%q' "$WEBSITE_TARGET_DIR") || true)"
  echo "    Website deployed."
fi
