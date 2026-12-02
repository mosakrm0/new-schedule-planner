#!/bin/sh
set -e

if [ "$(id -u)" = "0" ]; then
    TARGET_DIR="${DATA_DIR:-/app/public/data}"
    mkdir -p "$TARGET_DIR"

    if [ -n "$DATA_DIR" ] && [ ! -f "$TARGET_DIR/metadata.json" ]; then
        cp -n /app/public/data/*.csv /app/public/data/metadata.json "$TARGET_DIR"/ 2>/dev/null || true
    fi

    chown -R appuser:appuser "$TARGET_DIR"
    exec su-exec appuser "$@"
fi

exec "$@"
