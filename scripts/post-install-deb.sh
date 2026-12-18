#!/bin/bash
# OpenCluely sets up its Whisper venv and .env inside the per-user app-data
# directory on first launch, so there is nothing to bootstrap here.
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -q -f /usr/share/icons/hicolor || true
fi
exit 0
