#!/bin/sh
# Remove Panel Customizer from the current user's extensions.
set -eu

UUID="panel-customizer@VictorVoltzz"
DEST="$HOME/.local/share/cinnamon/extensions/$UUID"

if [ -d "$DEST" ]; then
    rm -rf "$DEST"
    echo "Removed $DEST"
else
    echo "Not installed at $DEST"
fi
echo "If it was enabled, disable it in System Settings -> Extensions."
