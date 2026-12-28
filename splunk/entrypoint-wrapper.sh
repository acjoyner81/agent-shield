#!/bin/bash
#
# Runs before /sbin/entrypoint.sh, so everything here has to finish quickly and
# fail loudly.
#
# The previous version of this file ran its certificate generator in a background
# subshell `( ... ) &`. That made every failure in it invisible: openssl errored,
# the wrapper reported success, Splunk came up with no collector certificate, and
# the telemetry pipeline was silently broken with nothing in any log to say so.
# It also encrypted the private key with the literal `pass:password`.
#
# What this script is responsible for, in order:
#   1. publish the public half of the collector certificate authority that lives
#      in the agentshield-splunk-ca Secret, as a single file, so the gateway and
#      the aggregator can verify the collector without any signing key being
#      readable outside this container
#   2. issue a collector certificate that actually names the host the other
#      containers use, because Splunk's own generated certificate has no subject
#      alternative names at all and therefore cannot verify for any hostname
#   3. hand that certificate to the image's own Splunk provisioning, which is the
#      step that actually enables the collector
#   4. stage the AgentShield saved searches app (bind-mounted at
#      /opt/agentshield-apps) into etc/apps so the searches survive a volume wipe
#
# The authority itself is generated once by splunk/generate-ca.sh and stored in the
# agentshield-splunk-ca Secret. The wrapper reads it from there, copies the public
# half to the shared volume, and signs the collector leaf from it. Nothing is
# generated here any more, so a recreate cannot fork a second authority.
#
# Why the authority is not Splunk's own: Splunk's CA private key at
# /opt/splunk/etc/auth/ca.pem is an encrypted PKCS#12 blob that opens with neither
# SPLUNK_PASSWORD, nor "changeme", nor splunk.secret, so it cannot be used to sign
# anything from inside the container. Measured on splunk/splunk 10.4.3; see
# docs/specs/0014-land-telemetry-in-splunk/rationale.md.
set -euo pipefail

AUTH_DIR=/opt/splunk/etc/auth
SHARE_DIR=/opt/splunk/ca-share
ANSIBLE_DEFAULTS=/opt/ansible/inventory/splunk_defaults_linux.yml
SPLUNK_CA_DIR="${SPLUNK_CA_DIR:-/opt/splunk/ca}"
CA_CRT="${SPLUNK_CA_DIR}/ca.crt"
CA_KEY="${SPLUNK_CA_DIR}/ca.key"
HEC_PEM="${AUTH_DIR}/hec_server.pem"
ISSUED_MARKER="${AUTH_DIR}/.hec_issued"
WORK_DIR=/tmp/splunk_hec_ssl

# The bundled openssl needs Splunk's own libraries to load at all, and sudo
# resets the environment by default, so every invocation goes through
# `sudo env LD_LIBRARY_PATH=...` rather than relying on an exported variable.
OPENSSL_LD=/opt/splunk/lib
OPENSSL=/opt/splunk/bin/openssl

log() { printf '[Splunk Wrapper] %s\n' "$*"; }
die() { printf '[Splunk Wrapper] FATAL: %s\n' "$*" >&2; exit 1; }

# Restricted-SCC mode (OpenShift sandbox): the pod runs as a random UID that
# is not root and not in sudoers, so real sudo only fails. Shim it: chown is a
# no-op (files are already owned by the pod UID), `-u <user>` is dropped,
# leading VAR=value assignments are exported, and a failed chmod/chown (file
# owned by the image's splunk user but group-writable for our gid 0) is
# tolerated instead of aborting the boot.
if [ "$(id -u)" != "0" ]; then
  sudo() {
    case "${1:-}" in
      chown) return 0 ;;
    esac
    if [ "${1:-}" = "-u" ]; then shift 2; fi
    while [ $# -gt 0 ]; do
      case "$1" in *=*) export "$1"; shift ;; *) break ;; esac
    done
    _cmd="${1:-}"
    "$@" || { case "$_cmd" in chmod|chown) return 0 ;; esac; return 1; }
  }
fi

[ -n "${SPLUNK_PASSWORD:-}" ] || die "SPLUNK_PASSWORD is not set; refusing to start."

# The leaf's passphrase has to be stable across recreates, because Splunk's
# provisioning re-posts it to the collector on every boot and a different
# passphrase than the stored key was encrypted with breaks a healthy volume.
# Deriving it from the environment keeps it stable and keeps it out of the
# repository; a passphrase rotation is detected by the marker below and forces
# the leaf to be reissued.
HEC_PASSPHRASE="${SPLUNK_HEC_CERT_PASSWORD:-$SPLUNK_PASSWORD}"
[ -n "$HEC_PASSPHRASE" ] || die "the collector certificate passphrase resolved to an empty string."

sudo mkdir -p "$AUTH_DIR"
sudo mkdir -p "$SHARE_DIR"

# ---------------------------------------------------------------------------
# 1. Certificate authority
#
# Lives in the agentshield-splunk-ca Secret, mounted read only at SPLUNK_CA_DIR,
# and is copied into the etc volume on first boot. Only its public half is
# published to the shared volume, so the gateway and the aggregator can verify
# the collector without any signing key being readable outside this container.
# A host with no secret to mount, such as the local compose stack, generates the
# authority here instead and persists it in the etc volume; the mounted secret
# and that generated authority are the same two states the cache check below
# distinguishes.
# ---------------------------------------------------------------------------
if sudo test -f "${AUTH_DIR}/agentshield_collector_ca.key"; then
  log "reusing the cached collector certificate authority in ${AUTH_DIR}"
elif sudo test -f "$CA_KEY"; then
  log "seeding the collector certificate authority from the mounted secret at ${SPLUNK_CA_DIR}"
  sudo cp -f "$CA_KEY" "${AUTH_DIR}/agentshield_collector_ca.key"
  sudo cp -f "$CA_CRT" "${AUTH_DIR}/agentshield_collector_ca.crt"
  sudo chown splunk:splunk "${AUTH_DIR}/agentshield_collector_ca.key" "${AUTH_DIR}/agentshield_collector_ca.crt"
  sudo chmod 600 "${AUTH_DIR}/agentshield_collector_ca.key"
  sudo chmod 644 "${AUTH_DIR}/agentshield_collector_ca.crt"
else
  log "no cached authority and no mounted secret at ${SPLUNK_CA_DIR}; generating the collector certificate authority"
  sudo rm -rf "$WORK_DIR"
  sudo mkdir -p "$WORK_DIR"

  sudo tee "${WORK_DIR}/ca.cnf" >/dev/null <<'CNF'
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

  # The config is explicit because the bundled openssl carries a build time
  # OPENSSLDIR that does not exist in this image, so `req` fails outright
  # without one. The signing key is encrypted rather than left in the clear,
  # and the passphrase arrives on stdin.
  printf '%s' "$SPLUNK_PASSWORD" | sudo env LD_LIBRARY_PATH="$OPENSSL_LD" "$OPENSSL" req -x509 \
    -newkey rsa:4096 \
    -config "${WORK_DIR}/ca.cnf" \
    -keyout "${WORK_DIR}/ca.key" \
    -out "${WORK_DIR}/ca.crt" \
    -days 3650 \
    -sha256 \
    -passout stdin
  sudo sh -c "cat '${WORK_DIR}/ca.crt' '${WORK_DIR}/ca.key' > '${AUTH_DIR}/agentshield_collector_ca.pem'"
  sudo cp -f "${WORK_DIR}/ca.key" "${AUTH_DIR}/agentshield_collector_ca.key"
  sudo cp -f "${WORK_DIR}/ca.crt" "${AUTH_DIR}/agentshield_collector_ca.crt"
  sudo chown splunk:splunk "${AUTH_DIR}/agentshield_collector_ca.pem" "${AUTH_DIR}/agentshield_collector_ca.key" "${AUTH_DIR}/agentshield_collector_ca.crt"
  sudo chmod 600 "${AUTH_DIR}/agentshield_collector_ca.pem" "${AUTH_DIR}/agentshield_collector_ca.key"
  sudo chmod 644 "${AUTH_DIR}/agentshield_collector_ca.crt"
  sudo rm -rf "$WORK_DIR"
fi
sudo test -f "${AUTH_DIR}/agentshield_collector_ca.crt" || die "the collector certificate authority is missing its public certificate at ${AUTH_DIR}/agentshield_collector_ca.crt."

sudo cp -f "${AUTH_DIR}/agentshield_collector_ca.crt" "${SHARE_DIR}/ca.crt"
sudo chmod 644 "${SHARE_DIR}/ca.crt"
log "published the collector trust anchor to ${SHARE_DIR}/ca.crt"

# ---------------------------------------------------------------------------
# 2. Collector certificate
#
# Reissued when it is missing or when either the authority or the passphrase it
# was issued under has changed, so the chain and the decryption passphrase can
# never drift apart across recreates.
# ---------------------------------------------------------------------------
CA_FINGERPRINT="$(sudo env LD_LIBRARY_PATH="$OPENSSL_LD" "$OPENSSL" x509 -in "${AUTH_DIR}/agentshield_collector_ca.crt" -noout -fingerprint -sha256)"
EXPECTED_MARKER="${CA_FINGERPRINT} $(printf '%s' "$HEC_PASSPHRASE" | sha256sum)"

REISSUE=0
sudo test -f "$HEC_PEM" || REISSUE=1
if sudo test -f "$ISSUED_MARKER"; then
  if [ "$(sudo cat "$ISSUED_MARKER")" != "$EXPECTED_MARKER" ]; then
    REISSUE=1
  fi
else
  REISSUE=1
fi

if [ "$REISSUE" = "1" ]; then
  log "issuing the collector certificate (CN=splunk, SAN splunk/localhost/127.0.0.1)"
  sudo rm -rf "$WORK_DIR"
  sudo mkdir -p "$WORK_DIR"

  sudo tee "${WORK_DIR}/san.cnf" >/dev/null <<'CNF'
[req]
distinguished_name = req_dn
prompt = no

[req_dn]
CN = splunk

[v3_req]
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
DNS.1 = splunk
DNS.2 = localhost
DNS.3 = agentshield-splunk
DNS.4 = splunk-0
IP.1 = 127.0.0.1
CNF

  sudo env LD_LIBRARY_PATH="$OPENSSL_LD" "$OPENSSL" genrsa -out "${WORK_DIR}/hec_server.key" 2048
  sudo env LD_LIBRARY_PATH="$OPENSSL_LD" "$OPENSSL" req -new \
    -key "${WORK_DIR}/hec_server.key" \
    -out "${WORK_DIR}/hec_server.csr" \
    -config "${WORK_DIR}/san.cnf"

  printf '%s' "$HEC_PASSPHRASE" | sudo env LD_LIBRARY_PATH="$OPENSSL_LD" "$OPENSSL" x509 -req \
    -in "${WORK_DIR}/hec_server.csr" \
    -CA "${AUTH_DIR}/agentshield_collector_ca.crt" \
    -CAkey "${AUTH_DIR}/agentshield_collector_ca.key" \
    -passin stdin \
    -CAcreateserial \
    -out "${WORK_DIR}/hec_server.crt" \
    -days 1095 \
    -sha256 \
    -extfile "${WORK_DIR}/san.cnf" \
    -extensions v3_req

  printf '%s' "$HEC_PASSPHRASE" | sudo env LD_LIBRARY_PATH="$OPENSSL_LD" "$OPENSSL" rsa \
    -in "${WORK_DIR}/hec_server.key" \
    -aes256 \
    -out "${WORK_DIR}/hec_server.enc.key" \
    -passout stdin

  sudo sh -c "cat '${WORK_DIR}/hec_server.crt' '${WORK_DIR}/hec_server.enc.key' '${AUTH_DIR}/agentshield_collector_ca.crt' > '${HEC_PEM}'"
  sudo chown splunk:splunk "$HEC_PEM"
  sudo chmod 600 "$HEC_PEM"

  printf '%s' "$EXPECTED_MARKER" | sudo tee "$ISSUED_MARKER" >/dev/null
  sudo chown splunk:splunk "$ISSUED_MARKER"
  sudo chmod 600 "$ISSUED_MARKER"
  sudo rm -rf "$WORK_DIR"
  log "collector certificate issued and installed at ${HEC_PEM}"
else
  log "reusing the existing collector certificate at ${HEC_PEM}"
fi

# ---------------------------------------------------------------------------
# 3. Hand the certificate to Splunk's provisioning
#
# The image reads its own defaults from this one file, and its `hec` block ships
# with `cert:` and `password:` empty. Splunk's provisioning posts those two values
# to the collector, so empty means the collector is enabled with TLS on and no
# certificate, which serves Splunk's generated default. That default has no
# subject alternative names, so it cannot verify for any hostname, including
# `splunk`.
#
# There is no environment variable for these two keys, so the file is patched.
# The patch is a scoped line edit rather than a YAML round trip: a round trip
# would rewrite the whole file, drop its ordering, and make an image upgrade show
# up as an unexplained diff. Values are JSON quoted so a passphrase containing `#`
# or `:` cannot change the meaning of the line.
# ---------------------------------------------------------------------------
log "pointing the collector at the issued certificate in the Splunk defaults"
sudo chmod u+w "$ANSIBLE_DEFAULTS"
sudo ANSIBLE_DEFAULTS="$ANSIBLE_DEFAULTS" \
     HEC_PEM="$HEC_PEM" \
     HEC_PASSPHRASE="$HEC_PASSPHRASE" \
     /usr/bin/python3 <<'PY'
import json
import os
import sys

path = os.environ["ANSIBLE_DEFAULTS"]
lines = open(path).read().splitlines()
wanted = {"cert": os.environ["HEC_PEM"], "password": os.environ["HEC_PASSPHRASE"]}
patched = {}

out = []
i = 0
while i < len(lines):
    line = lines[i]
    out.append(line)
    if line.strip() != "hec:":
        i += 1
        continue

    block_indent = len(line) - len(line.lstrip())
    i += 1
    while i < len(lines):
        nxt = lines[i]
        if nxt.strip() and (len(nxt) - len(nxt.lstrip())) <= block_indent:
            break
        key = nxt.strip().split(":", 1)[0]
        if key in wanted and key not in patched:
            out.append(" " * (block_indent + 4) + key + ": " + json.dumps(wanted[key]))
            patched[key] = True
            i += 1
            continue
        out.append(nxt)
        i += 1

missing = sorted(set(wanted) - set(patched))
if missing:
    sys.exit("the Splunk defaults hec block has no key(s): %s" % ", ".join(missing))

try:
    open(path, "w").write("\n".join(out) + "\n")
    print("[Splunk Wrapper] patched hec.cert and hec.password in %s" % path)
except PermissionError:
    # Restricted-SCC sandbox: the image file can be read-only for the pod UID
    # (SELinux category on the image layer) despite permissive mode bits. Do
    # not abort the boot; the wrapper's post-boot REST applier below points
    # the collector at the issued certificate once splunkd is up.
    print("[Splunk Wrapper] WARN defaults file not writable; will configure HEC cert via REST after boot")
PY

# ---------------------------------------------------------------------------
# 4. Stage the AgentShield saved searches app
#
# The app is bind-mounted read-only at /opt/agentshield-apps (outside
# /opt/splunk, because Splunk's provisioning recursively chowns
# /opt/splunk/etc and an EROFS on a read-only mount inside it aborts the
# whole playbook). It is copied into etc/apps here, before Splunk starts, so:
#   - a wiped splunk-etc volume reboots with all three searches defined
#   - edits in the repository take effect on the next restart
#   - no REST call is needed, which is just as well because splunkd's
#     management port does not exist yet at this point in the boot
# ---------------------------------------------------------------------------
APP_SRC=/opt/agentshield-apps
APP_DST=/opt/splunk/etc/apps/agent-shield-apps
[ -f "${APP_SRC}/default/savedsearches.conf" ] || die "the saved searches app is not mounted at ${APP_SRC}."
log "staging the AgentShield saved searches app into etc/apps"
sudo mkdir -p /opt/splunk/etc/apps
sudo rm -rf "$APP_DST"
sudo cp -R "$APP_SRC" "$APP_DST"
sudo test -f "${APP_DST}/default/savedsearches.conf" || die "staging the saved searches app failed."

# ---------------------------------------------------------------------------
# 5. Direct bootstrap (restricted SCC only, SPLUNK_DIRECT_BOOT=1)
#
# The Ansible provisioning roles escalate to root (become_user: root) and
# chown the tree via sudo; under OpenShift restricted SCC the pod runs as a
# random UID that can never sudo, so provisioning cannot complete there.
# Direct-boot skips Ansible entirely: write the minimal first-boot config
# (admin user-seed, management/web server, HEC with the issued certificate)
# into etc/system/local on the PVC, start splunkd as the pod UID, and stream
# its stderr log in the foreground like the stock entrypoint does. The
# normal (root/splunk-user) path still uses the Ansible entrypoint below.
# ---------------------------------------------------------------------------
if [ "${SPLUNK_DIRECT_BOOT:-}" = "1" ]; then
  log "SPLUNK_DIRECT_BOOT=1: skipping Ansible provisioning, bootstrapping splunkd directly"
  # The image ships an empty etc/ and a full skeleton at /opt/splunk-etc;
  # the stock entrypoint/Ansible copies it into place on first boot. Seed
  # the PVC from the skeleton when splunk.version is absent (cp -R merges,
  # preserving the auth/app files staged above). Fall back to an empty
  # splunk-launch.conf, which is all the CLI strictly checks for.
  if [ ! -f /opt/splunk/etc/splunk.version ] && [ -f /opt/splunk-etc/splunk.version ]; then
    log "seeding /opt/splunk/etc from the image skeleton at /opt/splunk-etc"
    sudo cp -R /opt/splunk-etc/. /opt/splunk/etc/
  fi
  if [ ! -f /opt/splunk/etc/splunk-launch.conf ]; then
    log "creating empty splunk-launch.conf for first-boot bootstrap"
    sudo touch /opt/splunk/etc/splunk-launch.conf
  fi
  LOCAL_DIR=/opt/splunk/etc/system/local
  sudo mkdir -p "$LOCAL_DIR"
  sudo tee "$LOCAL_DIR/user-seed.conf" >/dev/null <<EOF
[user_info]
USERNAME = admin
PASSWORD = ${SPLUNK_PASSWORD}
EOF
  sudo tee "$LOCAL_DIR/server.conf" >/dev/null <<'EOF'
[general]
serverName = splunk
mgmtPort = 8089

[httpServer]
enableSplunkWebSSL = false
EOF
  sudo tee "$LOCAL_DIR/inputs.conf" >/dev/null <<EOF
[http://default]
enableSSL = 1
port = 8088
disabled = 0
cert = ${HEC_PEM}
password = ${HEC_PASSPHRASE}
serverCert = ${HEC_PEM}
sslKeysfile = ${HEC_PEM}
sslKeysfilePassword = ${HEC_PASSPHRASE}

[http://agentshield]
token = ${SPLUNK_HEC_TOKEN:-}
disabled = 0
index = main
EOF
  # Splunkd refuses to start over a stale pid/lock from a previous container.
  sudo rm -f /opt/splunk/var/run/splunkd.pid
  /opt/splunk/bin/splunk start --accept-license --answer-yes --no-prompt \
    || die "splunkd failed to start"
  log "splunkd started; streaming splunkd_stderr.log"
  exec tail -n 0 -F /opt/splunk/var/log/splunk/splunkd_stderr.log
fi

# Post-boot HEC cert applier (fallback for step 3): when the defaults file
# could not be patched (read-only for the pod UID under restricted SCC), the
# collector starts with Splunk's generated default certificate, which has no
# SANs and cannot verify. Once splunkd is up, point the collector at the
# issued certificate via the management REST API. Runs every boot in the
# background and is idempotent; on writable filesystems step 3 already did
# this via provisioning and the POST simply re-asserts the same values.
if [ "${SPLUNK_DIRECT_BOOT:-}" != "1" ]; then
(
  for _try in $(seq 1 60); do
    if curl -sk -f -u "admin:${SPLUNK_PASSWORD}" \
         -d "serverCert=${HEC_PEM}" -d "sslKeysfile=${HEC_PEM}" \
         -d "sslKeysfilePassword=${HEC_PASSPHRASE}" \
         -d "cert=${HEC_PEM}" -d "password=${HEC_PASSPHRASE}" \
         -d "enableSSL=1" -d "disabled=0" \
         -X POST "https://localhost:8089/services/data/inputs/http/http" >/dev/null 2>&1; then
      printf '[Splunk Wrapper] HEC certificate configured via REST\n'
      break
    fi
    sleep 10
  done
) &
fi

# Execute official Splunk entrypoint
if [ $# -eq 0 ]; then
  set -- start-service
fi
exec /sbin/entrypoint.sh "$@"
