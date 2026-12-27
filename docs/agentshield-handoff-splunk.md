# AgentShield handoff: spec 0014 / feature 13 (Land Telemetry in Splunk)

Repo: /Users/anthonyjoyner/Documents/Projects/agent-shield
Branch: fix/shell-health-status (local only, nothing pushed)
Read: AGENTS.md, docs/specs/0014-land-telemetry-in-splunk/index.md, docs/specs/0014-land-telemetry-in-splunk/rationale.md

---

## 1. Status correction

Both of these are open, not done.

- Spec 0013 (UI Error Handling) is **In Progress**. Its fixes for the two Partial
  findings are uncommitted in 10 portal-frontend files plus
  docs/specs/0013-ui-error-handling/index.md and verify.md.
- Spec 0014 (Land Telemetry in Splunk) is **Proposed**. Scope feature 13 is
  **in-progress**. Only build tasks 1 and 2 are half attempted, in an untracked
  splunk/ directory. Nothing is committed.

The 201 from a real browser that was verified earlier was RBAC (spec 0005), not
this work.

---

## 2. What is already committed, do not redo or revert

Commit 54ca072, "fix: refuse the dev stand-in outside development, and
authenticate telemetry ingest":

- docker-compose.yml line 40 is now `DEV_MODE: "${DEV_MODE:-false}"`.
- gateway/auth.py raises RuntimeError when DEV_MODE is truthy while APP_ENV is not
  development, and logs a warning on every stand-in it serves.
- gateway/main.py `POST /v1/telemetry/logs` now depends on resolve_active_tenant and
  overwrites payload.tenant_id with the verified claim.
- 358 gateway tests pass.

docker-compose.yml is shared. The splunk service block in it is yours. The DEV_MODE
line is mine and is already committed, so do not try to revert it.

---

## 3. Blocking defects in the current uncommitted work

Do these in this order. Items 1 to 4 are correctness and secret hygiene, so they come
before any further feature work.

### 1. A secret is staged for commit

`splunk/default.yml:6` hardcodes:

    token: cd0f4b8b-e4c1-4bf0-8f2c-5412c4c00b20
    password: password

The file is untracked and one `git add splunk/` away from being permanent in git
history. It also contradicts the `${SPLUNK_HEC_TOKEN:?Set SPLUNK_HEC_TOKEN in .env}`
that docker-compose.yml already requires. Purge both literals, or delete the file
outright, per item 2.

### 2. `default.yml` is dead config, and the image already ships the equivalent

The file is mounted at `/tmp/defaults/default.yml:ro`. Nothing reads it. Confirmed
against `splunk/splunk:latest`:

- The only defaults mechanism in the image is `/usr/sbin/createdefaults.py`, which
  appends `$SPLUNK_ANSIBLE_HOME/inventory` to sys.path, imports `environ`, and runs
  the Splunk Ansible playbook. It reads environment variables only. It never opens a
  YAML file from /tmp.
- `grep -c defaults /sbin/entrypoint.sh` returns 4 hits, all of them the
  `create_defaults()` function that shells out to createdefaults.py.

Meanwhile the image already contains the settings you hand rolled, at
`/opt/ansible/inventory/splunk_defaults_linux.yml:80`:

    hec:
        enable: True
        port: 8088
        ssl: True
        token:
        cert:
        password:

So HEC enable, port and ssl are already correct out of the box, and
`SPLUNK_HEC_TOKEN` already flows through createdefaults.py into the playbook. The
only genuine gap is that `hec.cert` and `hec.password` are empty, which is why Splunk
falls back to its own `server.pem`.

Set those two on the image's own hec block rather than mounting an unread file. Two
workable ways, no strong preference:

- bind mount a patched `/opt/ansible/inventory/splunk_defaults_linux.yml` over that
  single path (a single file bind mount leaves the rest of /opt/ansible intact), or
- have the wrapper `sed` cert and password into the real file at runtime from env.

Do not commit a password literal either way. There is no extra_vars or
SPLUNK_EXTRA mechanism in this image, so a file mount or a runtime sed is the whole
option space.

### 3. The certificate generator will fail silently

`splunk/entrypoint-wrapper.sh:50` signs the HEC certificate with:

    -CAkey /opt/splunk/etc/auth/ca.pem -passin pass:password

docker-compose.yml mandates SPLUNK_PASSWORD via `:?`, and Splunk's keystore is sealed
with that admin password. The literal `password` therefore only works if somebody
sets `SPLUNK_PASSWORD=password`. Line 51 has the same problem with `-passout
pass:password` on the -des3 private key.

Worse, the whole generator runs in a subshell backgrounded with `&` under `set -e`.
When the signing fails, the subshell dies, Splunk comes up anyway with no
`hec_server.pem`, and HEC keeps the broken certificate. There is no signal.

Fix the passphrases to use the real admin password, and make a missing certificate a
loud, blocking failure rather than a backgrounded no-op.

### 4. The healthcheck cannot detect the bug it exists to catch

    docker-compose.yml:87
    test: ["CMD", "curl", "-k", "-s", "-f", "https://localhost:8088/services/collector/health"]

`gateway-python` gates on `splunk: condition: service_healthy`. With `-k`, curl
verifies nothing, so this check cannot fail on the certificate trust problem, which
is the entire reason spec 0014 exists. It will report healthy while the gateway still
cannot reach HEC.

Use `--cacert` against the published CA instead. That is the gateway's real path, so
a green check then means something.

Note: curl is present at /usr/bin/curl and /bin/curl. It is not an error in this
command. An earlier note claiming curl was missing was wrong; `which` is not installed
in the image, which caused the false reading.

### 5. The client half of the trust chain is unwired

- `splunk-ca` is mounted only into the splunk container, at
  `/opt/splunk/ca-share` (docker-compose.yml:83). `gateway-python` does not mount it.
- `gateway-python` sets no `REQUESTS_CA_BUNDLE` and no `SSL_CERT_FILE`.
- `SPLUNK_HEC_URL` still defaults to `http://splunk:8088/services/collector/raw`
  (docker-compose.yml:104), which is why every POST currently resets the connection.
  HEC defaults to `enableSSL=1`, so a plain http POST dies before authentication.

The gateway cannot verify HEC even once the server side is correct.

### 6. Known remaining bugs in gateway code, unfixed

These are in your slice. Fix them as part of finishing spec 0014.

- `gateway/aggregator.py:71` treats any HTTP 200 as success without inspecting the
  body, so a `{"code": 2}` or `{"text": "Invalid token"}` response is xacked away and
  the event is silently lost. This is the single most likely reason HEC has looked
  healthy while events disappear.
- DLQ direction conflict. `aggregator.py:148` uses `rpush`; `metering.py:166` and
  `:265` use `lpush`. Pick one and make the tests agree. Two existing tests currently
  pin opposite directions.
- `scrub_pii` at `aggregator.py:35` has zero call sites.
- The full prompt is written to `splunk_audit_queue` unscrubbed and uncapped, at
  `gateway/main.py:746-753`.
- `telemetry:queue` `xadd` has no MAXLEN at `gateway/telemetry.py:185`.
- `gateway/main.py:308-315` has no splunk entry in the probe list, so a dead Splunk
  will still show healthy on the dashboard.
- `gateway/main.py:339-345` `excluded_paths` is missing `/v1/telemetry/redrive`.

---

## 4. File ownership, so we do not collide

Mine, do not edit:

- `gateway/metering.py` and `gateway/tests/test_metering.py`,
  `gateway/tests/test_dashboard_api.py`. I am taking the metering review findings,
  which are the three usage roll-up defects, the dedup claim collision, and the SCAN
  glob tenant read. That is why they are absent from section 3.
- `gateway/auth.py`, `gateway/tests/test_auth0.py`, `gateway/tests/test_gateway.py`
- `docs/reviews/`

Yours:

- `splunk/`, the splunk block of `docker-compose.yml`
- `gateway/aggregator.py`, `gateway/telemetry.py`
- `gateway/main.py` for the enqueue path. I already committed the telemetry route
  auth change there, so read it before you edit it and do not revert it.
- `docs/specs/0013-ui-error-handling/`, `docs/specs/0014-land-telemetry-in-splunk/`,
  `docs/scope/scope.md`, `AGENTS.md`

---

## 5. Ground rules

- Commit nothing under `splunk/` until item 1 is resolved.
- Do not commit `docs/specs/0013-ui-error-handling/verify.md` with a verdict that
  claims a pass you have not observed. Both Partial findings are real and the fixes
  are uncommitted.
- When you finish, flip spec 0014 to In Progress and spec 0013 to Accepted only with a
  real verify record, then run `/scope` to reconcile feature 13.
- `gateway-python` bakes its image at build time and has no source volume, so a
  running container can be many changes behind. Run
  `docker compose up -d --build gateway-python` before trusting port 8000.
- A Homebrew `redis-server` already holds 127.0.0.1:6379, so the host `.env` value
  `redis://localhost:6379` is not the Redis the containers use. Drive metering from
  inside `gateway-python`.
- For local browser testing, DEV_MODE must be true in your gitignored `.env`, or
  dev-mock-token stops working. It defaults to false now, deliberately.