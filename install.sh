#!/bin/bash
# Registers (or removes) the native-messaging host for all installed Chromium-based browsers.
# Usage: ./install.sh [--uninstall]
set -euo pipefail

NAME="io.github.mfuehrer82.orca_sessions"
EXT_ID="${ORCA_SESSIONS_EXTENSION_ID:-abblflohmjipllalncfgmlpioafndkbe}"
DIR="$(cd "$(dirname "$0")" && pwd)"
HOST="$DIR/host/orca_sessions_host.py"
BROWSERS=("Google/Chrome" "Google/Chrome Beta" "Google/Chrome Canary" "Chromium"
          "BraveSoftware/Brave-Browser" "Microsoft Edge" "Vivaldi" "Arc/User Data")

if [ "${1:-}" = "--uninstall" ]; then
  for B in "${BROWSERS[@]}"; do
    rm -f "$HOME/Library/Application Support/$B/NativeMessagingHosts/$NAME.json"
  done
  echo "Native host removed. Remove the extension itself via chrome://extensions."
  exit 0
fi

[ "$(uname)" = "Darwin" ] || { echo "Only macOS is supported." >&2; exit 1; }
if ! /usr/bin/python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))' 2>/dev/null; then
  echo "/usr/bin/python3 (>= 3.8) is required. Install the Command Line Tools: xcode-select --install" >&2
  exit 1
fi
ORCA="${ORCA_CLI:-}"
for C in "$ORCA" /Applications/Orca.app/Contents/Resources/bin/orca "$HOME/Applications/Orca.app/Contents/Resources/bin/orca"; do
  [ -n "$C" ] && [ -x "$C" ] && { ORCA="$C"; break; }
done
[ -x "$ORCA" ] || echo "Warning: Orca CLI not found. Install Orca from https://onorca.dev or set ORCA_CLI." >&2

chmod +x "$HOST"
COUNT=0
for B in "${BROWSERS[@]}"; do
  BASE="$HOME/Library/Application Support/$B"
  [ -d "$BASE" ] || continue
  mkdir -p "$BASE/NativeMessagingHosts"
  cat > "$BASE/NativeMessagingHosts/$NAME.json" <<JSON
{
  "name": "$NAME",
  "description": "Orca Sessions for GitLab – bridge to the Orca CLI",
  "path": "$HOST",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
JSON
  echo "✓ registered for $B"
  COUNT=$((COUNT + 1))
done
[ "$COUNT" -gt 0 ] || { echo "No Chromium-based browser found." >&2; exit 1; }

cat <<EOF

Next: open chrome://extensions → enable Developer mode → Load unpacked → $DIR/extension
Expected extension ID: $EXT_ID
EOF
