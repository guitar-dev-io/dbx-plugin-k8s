#!/usr/bin/env bash
# Build the customised K8s Manager plugin into an installable .dbxp for this Mac.
# Needs: Go 1.25+ (go auto-downloads it if an older go is installed), Node 22+.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing '$1'. $2"; exit 1; }; }
need go   "Install with: brew install go"
need node "Install Node 22+ (for example: brew install node@22)"

PNPM="pnpm"
command -v pnpm >/dev/null 2>&1 || PNPM="npx --yes pnpm@10"
DBX_PLUGIN="dbx-plugin"
command -v dbx-plugin >/dev/null 2>&1 || DBX_PLUGIN="npx --yes @dbx-app/plugin-cli"

echo "==> Backend tests"
(cd backend && go test ./...)

echo "==> UI build"
(cd ui && $PNPM install --frozen-lockfile && $PNPM run build)

echo "==> Packaging"
rm -rf dist
$DBX_PLUGIN package . --output-dir dist

echo
echo "Done. Package:"
ls -1 "$ROOT"/dist/*.dbxp
