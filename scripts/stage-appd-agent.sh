#!/usr/bin/env bash
# Stage the full AppDynamics Java Agent tree into each Java service's build
# context so the Dockerfiles' `COPY appdynamics-agent ...` succeeds.
# The tree is gitignored (65 MB unpacked; *.jar already ignored) — never commit it,
# and never shrink it to a lone javaagent.jar: that 185 KB bootstrap alone cannot
# register (see docs/runbooks/apm-appdynamics-dynatrace.md §0a).
#
# Usage: scripts/stage-appd-agent.sh [path-to-AppServerAgent.zip]
# Default zip: ~/Downloads/AppServerAgent-1.8-26.10.0.38851.zip
set -euo pipefail

ZIP="${1:-$HOME/Downloads/AppServerAgent-1.8-26.10.0.38851.zip}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

[ -f "$ZIP" ] || { echo "agent zip not found: $ZIP" >&2; exit 1; }
unzip -qo "$ZIP" -d "$TMP/agent"

# Slim: drop OTEL extras, SDK examples, and signature files (agent runs without them).
rm -rf "$TMP/agent/otel" "$TMP/agent/ver"*/sdk
find "$TMP/agent" -name '*.asc' -delete

# Neutralise the wizard's placeholder tier/node; env vars override at runtime anyway.
CONF="$TMP/agent/conf/controller-info.xml"
sed -i '' \
  -e 's|<tier-name>.*</tier-name>|<tier-name>agent-shield-tier</tier-name>|' \
  -e 's|<node-name>.*</node-name>|<node-name>agent-shield-node</node-name>|' \
  "$CONF" 2>/dev/null || true

for svc in gateway-java mcp-server; do
  dest="$ROOT/java-services/$svc/appdynamics-agent"
  rm -rf "$dest"
  cp -R "$TMP/agent" "$dest"
  echo "staged -> $dest ($(du -sh "$dest" | cut -f1))"
done
