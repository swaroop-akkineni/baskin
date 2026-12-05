#!/bin/sh
set -eu

if [ "$#" -gt 1 ]; then
    printf 'Usage: %s [port]\n' "$0" >&2
    exit 2
fi

CDPATH= cd -- "$(dirname -- "$0")/../.."
export PORT="${1:-4173}"
exec ./start.sh
