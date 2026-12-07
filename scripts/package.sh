#!/usr/bin/env bash
# Build the release ZIP: dist/acaia-scale.reaplugin-<version>.zip
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
version="$(node -p "require('./acaia-scale.reaplugin/manifest.json').version")"
mkdir -p dist
archive="dist/acaia-scale.reaplugin-${version}.zip"
rm -f "$archive"
zip -qr -X "$archive" acaia-scale.reaplugin
echo "$archive"
