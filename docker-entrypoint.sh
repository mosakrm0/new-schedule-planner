#!/bin/sh
set -e

DATA_DIR="$(printf '%s' "${DATA_DIR:-}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
TARGET_DIR="${DATA_DIR:-/app/public/data}"

if ! mkdir -p "$TARGET_DIR" 2>/dev/null; then
    echo "[Entrypoint] Error: cannot create or write to $TARGET_DIR (uid $(id -u)). When bind-mounting a root-owned host directory to DATA_DIR, run the container with --user 0 (the entrypoint will chown and drop privileges to appuser) or adjust host directory ownership." >&2
    exit 1
fi

if [ -n "$DATA_DIR" ] && [ "$TARGET_DIR" != "/app/public/data" ]; then
    for f in /app/public/data/*.csv /app/public/data/metadata.json; do
        [ -e "$f" ] || continue
        base="$(basename "$f")"
        if [ ! -e "$TARGET_DIR/$base" ]; then
            cp "$f" "$TARGET_DIR/$base" || echo "[Entrypoint] Warning: failed to seed $base into $TARGET_DIR" >&2
        fi
    done
fi

if [ "$(id -u)" = "0" ]; then
    chown -R appuser:appuser "$TARGET_DIR"
    exec su-exec appuser "$@"
fi

exec "$@"
