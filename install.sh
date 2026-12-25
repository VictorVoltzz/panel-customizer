#!/bin/sh
# Install Panel Customizer for the current user.
set -eu

UUID="panel-customizer@VictorVoltzz"
SRC="$(cd "$(dirname "$0")" && pwd)/$UUID"
DEST="$HOME/.local/share/cinnamon/extensions/$UUID"

if [ ! -d "$SRC" ]; then
    echo "error: $SRC not found" >&2
    exit 1
fi

mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST"
cp -r "$SRC" "$DEST"
echo "Installed to $DEST"
echo "Enable 'Panel Customizer' in System Settings -> Extensions."
