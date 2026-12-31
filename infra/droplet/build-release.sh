#!/usr/bin/env bash
# Builds a self-contained KakiAgent release for the droplet (ADR-028) into a directory:
# the five Node roles' bundles, the database commands and migrations, the dashboard,
# operator console and widget builds, and production node_modules (hoisted, so the
# bundled roles resolve their npm dependencies from the release root). Nothing is built
# or installed on the droplet itself, so a deploy adds no memory or CPU load there.
#
#   infra/droplet/build-release.sh <out-dir>
#
# Run it on Linux x64 (CI's ubuntu runner, or WSL), the droplet's platform.
set -euo pipefail

out=${1:?usage: build-release.sh <out-dir>}
root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

if [ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]; then
  echo "build-release: build on Linux x86_64 (the droplet's platform), not $(uname -s)-$(uname -m)" >&2
  exit 1
fi

echo "==> install and build"
pnpm install --frozen-lockfile
pnpm build

echo "==> stage release in $out"
rm -rf "$out"
mkdir -p "$out"
# The workspace skeleton: every manifest, so the lockfile installs unchanged.
cp package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc .nvmrc "$out/"
for dir in apps/* packages/* e2e evals; do
  [ -f "$dir/package.json" ] || continue
  mkdir -p "$out/$dir"
  cp "$dir/package.json" "$out/$dir/"
done
# What runs: the role bundles, the database commands and migrations, the static builds.
for role in api realtime agent-worker ingest-worker scheduler-worker; do
  cp -R "apps/$role/dist" "$out/apps/$role/dist"
done
cp -R packages/db/dist packages/db/drizzle "$out/packages/db/"
# Read at run time: the api inlines the token CSS into its hosted pages (privacy notice).
cp -R packages/design-tokens/dist "$out/packages/design-tokens/dist"
cp -R apps/dashboard/dist "$out/apps/dashboard/dist"
cp -R apps/operator/dist "$out/apps/operator/dist"
cp -R apps/widget/dist "$out/apps/widget/dist"
cp -R infra/droplet/server "$out/server"

echo "==> production dependencies"
(
  cd "$out"
  # Hoisted: one flat node_modules at the root, which the bundles in apps/*/dist find by
  # walking up. Install scripts are skipped; only esbuild has one and it isn't needed.
  pnpm install --prod --frozen-lockfile --ignore-scripts --config.node-linker=hoisted \
    --config.engine-strict=false >/dev/null
)

git rev-parse HEAD >"$out/REVISION" 2>/dev/null || echo unknown >"$out/REVISION"
node -p "require('./apps/ingest-worker/package.json').dependencies['playwright-core']" \
  >"$out/PLAYWRIGHT_VERSION"
echo "==> release ready: $(du -sh "$out" | cut -f1) at $out (revision $(cat "$out/REVISION"))"
