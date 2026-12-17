#!/bin/sh
set -e

TARGET_DIR="${DATA_DIR:-/app/public/data}"
mkdir -p "$TARGET_DIR"

if [ -n "$DATA_DIR" ] && [ ! -f "$TARGET_DIR/metadata.json" ]; then
    if ! cp -n /app/public/data/*.csv /app/public/data/metadata.json "$TARGET_DIR"/; then
        echo "[Entrypoint] Warning: failed to seed initial data into $TARGET_DIR" >&2
    fi
fi

if [ "$(id -u)" = "0" ]; then
    chown -R appuser:appuser "$TARGET_DIR"
    exec su-exec appuser "$@"
fi

exec "$@"
