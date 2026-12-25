#!/usr/bin/env bash
# v6 build step for the vendored InstantDM app (server/inbound = dm-setter v3.3).
#
# RULE 1: nothing here edits the InstantDM source. It only compiles it (with the build config
# that lives OUTSIDE the app, server/tsconfig.inbound.json) and copies its schema file next to
# the compiled output, because the app loads schema.sql relative to its own location at runtime.
#
# Usage: bash scripts/build-inbound.sh        (from server/)
set -e
cd "$(dirname "$0")/.."
TSC="inbound/node_modules/.bin/tsc"
[ -x "$TSC" ] || TSC="./node_modules/.bin/tsc"
"$TSC" -p tsconfig.inbound.json
cp inbound/src/db/schema.sql inbound/dist/db/schema.sql
cp -R inbound/src/dashboard/assets inbound/dist/dashboard/ 2>/dev/null || true
echo "inbound/dist rebuilt (dm-setter v3.3, source untouched)."
