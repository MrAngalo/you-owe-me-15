#!/bin/sh
# Installs the dependencies of the folder this runs in when they are missing or the lockfile
# changed, then runs the command. node_modules is a named volume, so the packages built for
# the host (Windows, macOS) are never mixed with the ones for Linux
set -e

if ! cmp -s package-lock.json node_modules/.installed-lock; then
    echo "[dev] Installing dependencies in $(pwd)..."
    npm ci
    cp package-lock.json node_modules/.installed-lock
fi

exec "$@"
