#!/usr/bin/env bash
# Run the Decaid runtime conformance test against a Decaid checkout.
# Usage: scripts/test-in-decaid.sh /path/to/decaid
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
decaid="${1:?usage: scripts/test-in-decaid.sh /path/to/decaid}"
decaid="$(cd "$decaid" && pwd)"
target="$decaid/test/plugins/acaia_plugin_runtime_test.dart"

if [[ -e "$target" ]]; then
  echo "refusing to overwrite existing $target" >&2
  exit 1
fi

cp "$repo_root/decaid-runtime/acaia_plugin_runtime_test.dart" "$target"
trap 'rm -f "$target"' EXIT

cd "$decaid"
ACAIA_PLUGIN_DIR="$repo_root/acaia-scale.reaplugin" \
  flutter test --suppress-analytics test/plugins/acaia_plugin_runtime_test.dart
