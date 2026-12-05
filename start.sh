#!/bin/sh
set -eu
CDPATH= cd -- "$(dirname -- "$0")"
exec docker compose up --build --wait "$@"
