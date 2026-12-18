#!/bin/sh
# Installs the ST Overlay desktop launcher + icon for the current user.
# Usage: scripts/install-overlay-launcher.sh   (from the repo root)
set -eu

REPO="$(cd "$(dirname "$0")/.." && pwd)"
ICON_DIR="$HOME/.local/share/icons"
APP_DIR="$HOME/.local/share/applications"

mkdir -p "$ICON_DIR" "$APP_DIR"
cp "$REPO/desktop-overlay/st-overlay.svg" "$ICON_DIR/st-overlay.svg"
sed "s|__REPO__|$REPO|g" "$REPO/desktop-overlay/st-overlay.desktop" > "$APP_DIR/st-overlay.desktop"
chmod +x "$APP_DIR/st-overlay.desktop"

# Refresh desktop databases when available (ignore errors on minimal systems)
update-desktop-database "$APP_DIR" 2>/dev/null || true
kbuildsycoca6 2>/dev/null || true

echo "Installed: $APP_DIR/st-overlay.desktop (Icon: $ICON_DIR/st-overlay.svg)"
echo "Start via application menu (ST Overlay) or: python3 $REPO/desktop-overlay/overlay.py"
