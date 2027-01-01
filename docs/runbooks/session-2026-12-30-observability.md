# Session record — 2026-12-30: observability wiring (AppDynamics / Splunk / Dynatrace)

One-session account of getting the full observability loop running in the
`acjoyner-dev` OpenShift project, what was broken at each layer, and what was
changed to fix it. Companion docs: the APM runbook
(`apm-appdynamics-dynatrace.md`, §0a incident + §8 verified state) and Spec 0021
(marked Implemented). This file is the chronological record; those are the
how-to references.

## TL;DR

AppDynamics agents, Splunk HEC ingestion, and Dynatrace OTLP export all work
end-to-end: JVM services register with the AppDynamics controller (app
`agent-shield` 196112), the telemetry aggregator ships Redis backlog to Splunk
(HEC verified against the AgentShield CA), and Java traces flow
app → OTel collector (`:4318`) → Dynatrace tenant `jdq40853` (collector metrics:
accepted = sent, failed = 0). The stack deployments that were scaled to 0
(telemetry-aggregator, gateway-python, portal, fulfillment-postgres) are back
at 1/1. One operator action remains: rotate the Dynatrace token pasted into
chat during setup (§6).

## 1. AppDynamics: four stacked failures

The Java agent "never registered" (controller: 0 of 0 tiers) while every
`-Dappdynamics.*` flag looked right. Causes, in the order they had to be fixed:

1. **Stub JAR.** The `appd-agent` ConfigMap mounted a single 185,275-byte
   `agent.jar`. That file is only the bootstrap; the runtime is
   `ver26.10.0.38851/lib/appagent.jar` (11 MB) plus `conf/`, `lib/tp/`, etc.
   (~65 MB unpacked). JVM log: `Couldn't find Agent classes on boot classpath`.
   ConfigMaps cannot carry the bundle (1 MiB limit) — size trap confirmed.
2. **Wrong credentials.** `.env` held the *EUM* account
   (`free-trial-1798554733000`) and a stale key. The wizard-generated
   `conf/controller-info.xml` inside the downloaded agent ZIP carries the
   values the controller expects (tenant `invaders202612290030322` from the
   controller hostname, its own access key). Native env name for the key is
   `APPDYNAMICS_AGENT_ACCOUNT_ACCESS_KEY`.
3. **Redis at 0 replicas.** `statefulset/redis` was `0/0` and the
   `agentshield-redis` Service selector (`app=fulfillment-redis`) didn't match
   pod labels (`app=redis`) → `<none>` endpoints → gateway-java Spring context
   couldn't start cleanly. Fixed by scaling the StatefulSet to 1 and correcting
   the selector (endpoints then populated).
4. **Flag format.** Standard properties
   (`controller.hostName` / `controller.port` / `controller.ssl.enabled` +
   explicit `applicationName`/`tierName`/`nodeName`) replaced the
   `controller.url=…/controller` form.

**Fix:** bake the full unpacked agent tree into the service images.
`scripts/stage-appd-agent.sh` prepares the (gitignored) `appdynamics-agent/`
tree in each build context; both Dockerfiles `COPY` it to
`/opt/appdynamics/agent`, `chmod -R a+rwX` (random-UID pods must write agent
logs), and use a shell entrypoint:
`-javaagent:/opt/appdynamics/agent/javaagent.jar` with env-driven
`-Dappdynamics.*` properties and node name = pod hostname.
Verified: `Registered app server agent with Node ID[…]` +
`Started AppDynamics Java Agent Successfully.` on both services
(current nodes 1417726 gateway-java, 1417722 mcp-server, component 531346).

## 2. Splunk: CA permission that wasn't (anymore)

Historical error `sh: /opt/splunk/etc/auth/agentshield_collector_ca.pem:
Permission denied` did not reproduce on the current direct-boot wrapper path
(restricted-SCC shim, `SPLUNK_DIRECT_BOOT=1`). Actions taken:

- Scaled `statefulset/splunk` 0 → 1; wrapper logs show cached CA reused,
  trust anchor published to `/opt/splunk/ca-share/ca.crt`, collector cert
  reused, splunkd started.
- Verified end-to-end (no `-k`): HEC `POST` to
  `https://agentshield-splunk:8088/services/collector/event` with the AgentShield
  CA → `200 Success`, `ssl_verify=0`.
- Fixed manifest drift: base `splunk.yaml` had
  `SPLUNK_HEC_CA=/etc/agentshield/splunk-ca/ca.crt` (the *consumer* path) while
  the pod mounts the Secret at `/opt/splunk/ca`; corrected to
  `/opt/splunk/ca/ca.crt` + explicit `SPLUNK_CA_DIR`, live-patched and rolled,
  HEC re-verified after rollout.

## 3. Dynatrace: collector + two silent-drop bugs

- Deployed `dynatrace-otlp-collector` (contrib 0.111.0; gRPC `:4317`, HTTP
  `:4318`) in `acjoyner-dev`; tenant URL
  `https://jdq40853.live.dynatrace.com/api/v2/otlp` in ConfigMap, token in Secret.
- Instrumented both Java services with `micrometer-tracing-bridge-otel`.
  Spans still didn't arrive — collector metrics proved it
  (`accepted_spans = 1`, only the smoke span). Two causes:
  1. **Wrong port:** apps pointed at `:4317/v1/traces` (gRPC); Micrometer speaks
     HTTP/protobuf → must be `:4318/v1/traces`.
  2. **Missing exporter:** the bridge does *not* bundle
     `opentelemetry-exporter-otlp`; without it Boot's tracing
     auto-configuration backs off silently. Added the dependency to both POMs.
- After both fixes + traffic: collector counters went
  `accepted 1 → 115`, `sent 115`, `refused 0`, `send_failed 0` — i.e. Dynatrace
  accepted every batch. (Direct JSON→Dynatrace returns `415`: DT wants
  protobuf; the collector transcodes JSON→protobuf, which is the intended path.)
- **ReplicaSet quota:** rollouts blocked at `count/replicasets.apps = 30/30`;
  pruned 26 zero-replica ReplicaSets to recover headroom.

## 4. Stack bring-up (deployments found at 0 replicas)

| Deployment | Was | Now | Evidence |
|---|---|---|---|
| `telemetry-aggregator` | 0/0 | 1/1 | Startup shipped Redis backlog to Splunk HEC (`200 OK`), batches flowing |
| `gateway-python` | 0/0 | 1/1 | Uvicorn up, `/health` 200 |
| `portal` | 0/0 | 1/1 | Route `200`; dashboard API calls flowing |
| `fulfillment-postgres` (StatefulSet) | 0/0 | 1/1 | Pod Running/Ready after scale-up |
| `splunk`, `redis-0`, `gateway-java`, `mcp-server`, `dynatrace-otlp-collector` | running | 1/1 | see §1–3 |
| `resilient-fulfillment-service` | 0/0 | **still 0/0** | Sample app; decision pending (§6) |

## 5. Docker Sandboxes org (set up same day)

Roles: **CEO** = project owner (approvals; sole holder of Dynatrace UI
actions); **CTO** = coordinating agent on the host (cluster ops, git,
integration); **Senior Architect** = design decisions recorded in docs;
**Senior Devs** = one `sbx` microVM per app, workspace-mounted to that app's
directory, driven via `sbx exec`:

| Sandbox | Agent | Workspace |
|---|---|---|
| `dev-gateway-java` | shell | `java-services/gateway-java` |
| `dev-mcp-server` | shell | `java-services/mcp-server` |
| `dev-gateway-python` | shell | `gateway` |
| `dev-portal` | shell | `portal-frontend` |
| `solo` (pre-existing) | opencode | repo root |

Network policy: **Balanced only** — verified the sole global policy
(198 scoped allows: AI services + Maven/npm/PyPI/Docker registries,
default-deny fallback, no wildcard allow-all). Sandbox notes: Java/Node
toolchains are *not* preinstalled in the shell kits (Python is); apt over
HTTP is blocked by Balanced (403 via proxy) — install toolchains via HTTPS
sources (SDKMAN/Temurin tarball) inside the sandbox.

## 6. Open items

1. **Rotate the Dynatrace token** pasted into chat during setup: mint a
   scoped access token (`dt0c01…`, `openTelemetryTrace.ingest` +
   `metrics.ingest`), patch `agentshield-secrets`, restart the collector,
   revoke the old platform token. Re-check `send_failed_spans` stays 0.
2. **`resilient-fulfillment-service`** — ~~decide: bring up (its Postgres now
   runs) or leave as an parked sample app.~~ **Resolved — brought up:**
   scaled `fulfillment-postgres` + `fulfillment-redis` to 1 and the service
   (HPA min=max=2) to 2/2 Ready. Verified `/actuator/health` UP (PostgreSQL
   + Redis 7.4.12), `/api/v1/orders` returns persisted orders,
   `/actuator/prometheus` emitting metrics.
3. **gateway-python DB endpoints** — ~~health is fine without Postgres;
   DB-backed routes need the `agentshield-postgres` service that doesn't
   exist in-cluster yet (only `fulfillment-postgres` does).~~ **Resolved:**
   `agentshield-postgres` deployed (`deploy/kubernetes/base/postgres.yaml`,
   StatefulSet + headless Service, `POSTGRES_PASSWORD` added to
   `agentshield-secrets`); verified DNS + TCP + auth from both the postgres
   pod (`select 1` → `1|agentshield|agentshield`) and a running
   gateway-python pod (`DATABASE_URL` host resolves, TCP 5432 connects,
   `/health` 200).
4. **Push** branch `free-models` (5 commits this session) / open PR when ready.

## 7. Commits this session (branch `free-models`)

| Commit | Subject |
|---|---|
| `a63a91e` | feat(apm): bake full AppDynamics agent into java service images |
| `f77b9cc` | fix(apm): correct AppDynamics/Splunk CA env wiring in manifests |
| `c736982` | feat(apm): instrument java services for Dynatrace OTLP via collector |
| `eabd6c4` | fix(apm): add OTLP exporter dep and use collector HTTP port 4318 |
| `f98cf55` | docs(apm): record verified observability state and silent-drop gotchas |

Plus live-cluster changes not in git: derivative `*-appd` images/BCs
(fallbacks), collector deployment, Secret/ConfigMap patches, ReplicaSet prune,
0→1 scale-ups above.
