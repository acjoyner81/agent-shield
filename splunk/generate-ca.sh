#!/usr/bin/env bash
# Generate the Splunk collector certificate authority once and store it in the
# agentshield-splunk-ca Secret as ca.crt (public) and ca.key (encrypted private).
#
# The Secret is the source of truth for the collector CA. The Splunk entrypoint
# wrapper reads it from the mounted secret, publishes the public half, and signs
# the collector leaf from it. The gateway and the telemetry aggregator mount only
# the public certificate, so no signing key is ever readable outside Splunk.
#
#   ./splunk/generate-ca.sh
#
# Idempotent: an existing agentshield-splunk-ca Secret holding a certificate
# authority is left alone, so a recreate never forks a second authority.
set -euo pipefail

NAMESPACE="${NAMESPACE:-acjoyner-dev}"
SPLUNK_PASSWORD="${SPLUNK_PASSWORD:-}"
SPLUNK_HEC_CERT_PASSWORD="${SPLUNK_HEC_CERT_PASSWORD:-$SPLUNK_PASSWORD}"

if [ -z "$SPLUNK_PASSWORD" ]; then
  echo "SPLUNK_PASSWORD is required; refusing to generate a collector CA without it." >&2
  exit 1
fi

CA_CRT_B64="$(kubectl -n "$NAMESPACE" get secret agentshield-splunk-ca -o jsonpath='{.data.ca\.crt}' 2>/dev/null || true)"
if [ -n "$CA_CRT_B64" ] && printf '%s' "$CA_CRT_B64" | base64 -d 2>/dev/null | grep -q -- 'BEGIN CERTIFICATE'; then
  echo "agentshield-splunk-ca already holds a certificate authority; leaving it alone."
  exit 0
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

cat > "${WORK_DIR}/ca.cnf" <<'CNF'
[req]
distinguished_name = req_dn
prompt = no
x509_extensions = v3_ca

[req_dn]
CN = AgentShield Collector CA

[v3_ca]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
CNF

printf '%s' "$SPLUNK_HEC_CERT_PASSWORD" | openssl req -x509 \
  -newkey rsa:4096 \
  -config "${WORK_DIR}/ca.cnf" \
  -keyout "${WORK_DIR}/ca.key" \
  -out "${WORK_DIR}/ca.crt" \
  -days 3650 \
  -sha256 \
  -passout stdin

kubectl -n "$NAMESPACE" create secret generic agentshield-splunk-ca \
  --from-file=ca.crt="${WORK_DIR}/ca.crt" \
  --from-file=ca.key="${WORK_DIR}/ca.key" \
  --dry-run=client -o yaml | kubectl -n "$NAMESPACE" apply -f -

echo "created agentshield-splunk-ca in namespace ${NAMESPACE}"
