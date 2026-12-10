#!/usr/bin/env bash
set -euo pipefail

site_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
app_dir="$site_dir/../../one/packages/filer.browser"
if [[ ! -f "$app_dir/package.json" ]]; then
    echo "Missing browser app package: $app_dir/package.json" >&2
    exit 1
fi

pnpm --dir "$app_dir" run build --base /app/
test -s "$app_dir/dist/index.html"

output="$(mktemp -d)"
trap 'rm -rf "$output"' EXIT
node "$site_dir/stage-release.mjs" "$app_dir/dist" "$output"
wrangler pages deploy "$output" --project-name filer-one --branch main
