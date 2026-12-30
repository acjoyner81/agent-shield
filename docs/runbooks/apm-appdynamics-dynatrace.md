# APM Runbook — AppDynamics & Dynatrace (Spec 0021)

Commands to enable, verify, and troubleshoot the APM integration for AgentShield.
The manifests live in `deploy/kubernetes/overlays/apm/`:
- AppDynamics javaagent patches for `gateway-java` and `mcp-server` (`gateway-java-appdynamics.yaml`, `mcp-server-appdynamics.yaml`)
- Dynatrace OTLP collector (`dynatrace-collector.yaml`)

## 0a. ⚠️ 2026-12-30 incident: why the agent never registered (read this first)

The agent reported `Showing 0 of 0 Tiers` in the controller for days while every
`-Dappdynamics.*` flag looked correct. Three stacked causes, in the order they had to be fixed:

1. **Stub JAR (root cause).** The `appd-agent` ConfigMap mounted a single **185,275-byte**
   `agent.jar`. That file is only the AppDynamics *bootstrap*; the agent runtime lives in
   `ver<version>/lib/appagent.jar` (11 MB) plus `conf/`, `multi-release/`, and supporting
   jars. With only the stub present, the JVM logged
   `Couldn't find Agent classes on boot classpath` and never reached controller
   registration — no flag tuning or traffic can compensate for missing classes.
   **Never route the agent bundle through a ConfigMap** (1 MiB data limit; the full tree is
   ~65 MB unpacked / ~82 MB zipped). Bake it into the image, or stage it with an
   `initContainer` + `emptyDir` populated from a registry/artifact source. ConfigMaps are
   for small text properties only.
2. **Wrong account name / access key.** The local `.env` values
   (`APPDYNAMICS_ACCOUNT_NAME=free-trial-1798554733000`, key `780e3873-…`) are the *EUM*
   account / a stale key. The wizard-generated `conf/controller-info.xml` inside the
   downloaded agent ZIP carries the values the SaaS controller actually expects
   (`<account-name>invaders202612290030322</account-name>`, its own `<account-access-key>`).
   Copy **those**, not the `.env` ones. Note the native env var for the key is
   `APPDYNAMICS_AGENT_ACCOUNT_ACCESS_KEY` (agent) — `…_AGENT_ACCESS_KEY` alone is ignored.
3. **Redis scaled to 0** (`statefulset/redis` at `0/0`, `agentshield-redis` service
   selector `app=fulfillment-redis` vs pod labels `app=redis` → `<none>` endpoints).
   gateway-java couldn't connect to Redis, so the app never finished starting and the
   agent never got a clean registration window. Fixed by scaling the StatefulSet to 1 and
   correcting the Service selector to `app: redis`.

### What fixed it (the working setup, acjoyner-dev, 2026-12-30)

Derivative images built on-cluster from the running images, agent tree baked in:

```bash
# context: unpacked AppServerAgent-1.8-26.10.0.38851 at ./agent (drop otel/ + *.asc to slim it)
# Dockerfile (per service, FROM the existing <svc>:latest):
#   USER 0
#   COPY agent /opt/appdynamics/agent
#   RUN chmod -R a+rwX /opt/appdynamics/agent   # random-UID pods must write agent logs
#   ENTRYPOINT ["/bin/sh","-c","exec java -javaagent:/opt/appdynamics/agent/javaagent.jar \
#     -Dappdynamics.controller.hostName=${APPDYNAMICS_CONTROLLER_HOST_NAME:-invaders202612290030322.saas.appdynamics.com} \
#     -Dappdynamics.controller.port=${APPDYNAMICS_CONTROLLER_PORT:-443} \
#     -Dappdynamics.controller.ssl.enabled=${APPDYNAMICS_CONTROLLER_SSL_ENABLED:-true} \
#     -Dappdynamics.agent.accountName=${APPDYNAMICS_AGENT_ACCOUNT_NAME:-invaders202612290030322} \
#     -Dappdynamics.agent.accountAccessKey=${APPDYNAMICS_AGENT_ACCOUNT_ACCESS_KEY:-$APPDYNAMICS_AGENT_ACCESS_KEY} \
#     -Dappdynamics.agent.applicationName=${APPDYNAMICS_AGENT_APPLICATION_NAME:-agent-shield} \
#     -Dappdynamics.agent.tierName=${APPDYNAMICS_AGENT_TIER_NAME:-agent-shield-tier} \
#     -Dappdynamics.agent.nodeName=${APPDYNAMICS_AGENT_NODE_NAME:-$HOSTNAME} -jar app.jar"]
oc -n acjoyner-dev create imagestream gateway-java-appd   # (and mcp-server-appd)
oc -n acjoyner-dev apply -f <buildconfig>.yaml             # binary source, Docker strategy, output <svc>-appd:latest
oc -n acjoyner-dev start-build gateway-java-appd --from-dir=<ctx> --follow --wait=true
oc -n acjoyner-dev set image deploy/gateway-java gateway-java=<registry>/acjoyner-dev/gateway-java-appd:latest
oc -n acjoyner-dev set env deploy/gateway-java \
  APPDYNAMICS_CONTROLLER_HOST_NAME=invaders202612290030322.saas.appdynamics.com \
  APPDYNAMICS_CONTROLLER_PORT=443 APPDYNAMICS_CONTROLLER_SSL_ENABLED=true \
  APPDYNAMICS_AGENT_ACCOUNT_NAME=invaders202612290030322 \
  APPDYNAMICS_AGENT_ACCOUNT_ACCESS_KEY=<from agent conf/controller-info.xml> \
  APPDYNAMICS_AGENT_APPLICATION_NAME=agent-shield APPDYNAMICS_AGENT_TIER_NAME=agent-shield-tier
# NOTE: remove any deployment-level `command: [java, -jar, app.jar, …]` — it overrides the image entrypoint.
```

Proof it worked (look for these, not just the *absence* of errors):

```
Registered app server agent with Node ID[1417718] Component ID[531346] Application ID [196112]
Started AppDynamics Java Agent Successfully.
```

✅ **Baked into the Dockerfiles (2026-12-30, verified end-to-end):** both
`java-services/{gateway-java,mcp-server}/Dockerfile`s now `COPY appdynamics-agent
/opt/appdynamics/agent` (`chmod -R a+rwX`) with the shell entrypoint from above, and both
deployments were repointed to the rebuilt `gateway-java:latest` / `mcp-server:latest`
(OC binary builds `gateway-java-2`, `mcp-server-2` from the repo contexts) — registration
re-verified after the switch (Nodes 1417719/1417720). The earlier `*-appd` derivative
images/BCs are now just fallbacks. The staged `appdynamics-agent/` trees are **gitignored**
(~65 MB each; `*.jar` already ignored) — repopulate them with
`scripts/stage-appd-agent.sh` after a fresh clone; a missing tree fails the build loudly
(rather than silently dropping the agent). Never commit the 82 MB ZIP.

All commands are copy-paste editable. Set these first:

```bash
NS=agentshield
OC="oc -n $NS"
APM_OVERLAY=deploy/kubernetes/overlays/apm
```

## 0. Prerequisites / artifacts

| Artifact | Where it goes | Notes |
|---|---|---|
| AppDynamics Java Agent (full tree, ~65 MB unpacked) | inside the image at `/opt/appdynamics/agent/` (bootstrap `javaagent.jar` + `ver<version>/lib/appagent.jar` + `conf/`) | unpack `AppServerAgent-*.zip` and `COPY agent /opt/appdynamics/agent`. **A lone 185 KB `javaagent.jar` is a stub and will not register** — see §0a |
| AppDynamics access key | Secret `agentshield-secrets`, key `APPDYNAMICS_AGENT_ACCESS_KEY` | controller UI → Administration → Agent Keys |
| Dynatrace environment URL | ConfigMap `agentshield-config`, key `DYNATRACE_API_URL` | must be the OTLP base, e.g. `https://<env>.live.dynatrace.com/api/v2/otlp` |
| Dynatrace API token | Secret `agentshield-secrets`, key `DT_API_TOKEN` | needs `openTelemetryTrace.ingest` + `metrics.ingest` scopes |

## 1. Enable the flags

```bash
# flip the flags (default is "false" so nothing changes until you do this)
oc -n $NS patch configmap agentshield-config --type merge \
  -p '{"data":{"APPDYNAMICS_ENABLED":"true","DYNATRACE_ENABLED":"true","DYNATRACE_API_URL":"https://<env>.live.dynatrace.com/api/v2/otlp"}}'

# check
$OC get configmap agentshield-config -o jsonpath='{.data.APPDYNAMICS_ENABLED} {.data.DYNATRACE_ENABLED} {.data.DYNATRACE_API_URL}{"\n"}'
```

## 2. Create / update the APM credentials (Secrets only)

```bash
# never commit these values
oc -n $NS create secret generic agentshield-secrets \
  --from-literal=APPDYNAMICS_AGENT_ACCESS_KEY='<agent-access-key>' \
  --from-literal=DT_API_TOKEN='<dt-api-token>' \
  --dry-run=client -o yaml | oc apply -f -

# verify the keys exist without printing the values
$OC get secret agentshield-secrets -o jsonpath='{.data}' | python3 -c "import json,sys; print(sorted(json.load(sys.stdin)))"
```

## 3. Deploy the APM overlay

```bash
# render first (review what will be applied)
kubectl kustomize $APM_OVERLAY | less

# apply
oc apply -k $APM_OVERLAY

# rollout the patched JVM services
$OC rollout restart deployment/gateway-java deployment/mcp-server
$OC rollout status deployment/gateway-java
$OC rollout status deployment/mcp-server
$OC rollout status deployment/dynatrace-otlp-collector
```

## 4. AppDynamics commands (javaagent)

The javaagent is attached through `JAVA_TOOL_OPTIONS` (see the patch):

```
-javaagent:/opt/appdynamics/javaagent.jar
-Dappdynamics.agent.applicationName=agent-shield
-Dappdynamics.agent.tierName=gateway-java
-Dappdynamics.agent.nodeName=$(POD_NAME)
```

Controller connection settings are additional env vars on the container:

```bash
# example values; add them with oc set env or a patch
$OC set env deployment/gateway-java \
  APPDYNAMICS_CONTROLLER_HOST_NAME='<controller-host>' \
  APPDYNAMICS_CONTROLLER_PORT='443' \
  APPDYNAMICS_CONTROLLER_SSL_ENABLED='true' \
  APPDYNAMICS_AGENT_ACCOUNT_NAME='<account>'
```

Verify the agent attached and connected:

```bash
POD=$($OC get pod -l app=gateway-java -o jsonpath='{.items[0].metadata.name}')

# the javaagent is on the JVM command line
$OC exec $POD -- sh -c 'ps -ef | grep -i javaagent | grep -v grep'

# the env vars are visible
$OC exec $POD -- env | grep -E "JAVA_TOOL_OPTIONS|APPDYNAMICS"

# agent logs — require the positive registration line, absence of errors is not proof
$OC logs $POD | grep -iE "Registered app server agent|Started AppDynamics|Couldn't find Agent classes"
$OC exec $POD -- sh -c 'ls -lh /opt/appdynamics/agent/javaagent.jar /opt/appdynamics/agent/ver*/lib/appagent.jar'
```

Expected evidence: `Registered app server agent with Node ID[…] … Application ID […]` and
`Started AppDynamics Java Agent Successfully.`, no `Couldn't find Agent classes on boot classpath`,
and the tier/node appears in the AppDynamics controller UI within a couple of minutes.
In the baked-image entrypoint the flags above are supplied by the shell entrypoint + env vars,
not `JAVA_TOOL_OPTIONS` — don't apply both (double `-javaagent` load).

## 5. Dynatrace commands (OTLP collector)

```bash
# collector is up and configured
$OC get pods -l app=dynatrace-otlp-collector
$OC logs deployment/dynatrace-otlp-collector --tail=50
$OC port-forward svc/dynatrace-otlp-collector 4318:4318 13133:13133 &

# collector health (health_check extension on 13133)
curl -s http://localhost:13133/ | head -5

# send a test OTLP/HTTP trace to the collector (it forwards it to Dynatrace)
curl -s -X POST http://localhost:4318/v1/traces \
  -H 'Content-Type: application/json' \
  -d '{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"apm-smoke-test"}}]},"scopeSpans":[{"spans":[{"traceId":"5B8EFFF798038103D269B633813FC60C","spanId":"EEE19B7EC3C1B174","name":"smoke-test","kind":1,"startTimeUnixNano":"1700000000000000000","endTimeUnixNano":"1700000001000000000"}]}]}]}'

# point an app at the collector (in-cluster endpoint)
#   OTEL_EXPORTER_OTLP_ENDPOINT=http://dynatrace-otlp-collector:4317
#   OTEL_EXPORTER_OTLP_PROTOCOL=grpc
```

**As deployed 2026-12-30 (tenant `jdq40853`, acjoyner-dev):** collector applied from
`dynatrace-collector.yaml` (namespace rewritten to `acjoyner-dev`), live ConfigMap
`DYNATRACE_API_URL=https://jdq40853.live.dynatrace.com/api/v2/otlp`, `DT_API_TOKEN` in
`agentshield-secrets`. Java services carry `micrometer-tracing-bridge-otel` and export via
`MANAGEMENT_OTLP_TRACING_ENDPOINT=http://dynatrace-otlp-collector:4318/v1/traces` (**4318** = HTTP receiver; 4317 is gRPC — Micrometer speaks HTTP/protobuf, and the bridge alone ships nothing without the `opentelemetry-exporter-otlp` dependency) with
`MANAGEMENT_TRACING_SAMPLING_PROBABILITY=1.0` (set per-deployment). Verify: traffic →
collector logs show no exporter errors; spans appear in Dynatrace under the service names
(`gateway-java`, `agentshield-mcp-server`). A platform token (`dt0s16…`) was pasted into
chat during setup — **rotate it** and replace with a scoped API token
(`openTelemetryTrace.ingest` + `metrics.ingest`) via
`oc patch secret agentshield-secrets -p '{"stringData":{"DT_API_TOKEN":"…"}}'` + collector restart.

Expected evidence: the collector log shows the export without errors, and the span appears in Dynatrace under the `apm-smoke-test` service.

## 6. Work triage

| Symptom | Likely cause | First commands | Deeper commands | Expected evidence / fix |
|---|---|---|---|---|
| `JAVA_TOOL_OPTIONS` not set in pod | overlay not applied or patch target mismatch | `$OC exec $POD -- env \| grep JAVA_TOOL` | `oc get deploy gateway-java -o yaml \| grep -A3 JAVA_TOOL` | env present; if not, re-apply `oc apply -k $APM_OVERLAY` |
| Agent log: `Could not connect to controller` | wrong controller host/port/account or network | `$OC logs $POD \| grep -i appdynamics` | `$OC exec $POD -- env \| grep APPDYNAMICS`; `$OC exec $POD -- curl -sS -o /dev/null -w '%{http_code}' https://<controller>:` | `200`/`302` from controller; fix host/port/SSL |
| Agent log: `Invalid access key` / `401` | bad/rotated access key | check the Secret key exists | `$OC get secret agentshield-secrets -o jsonpath='{.data.APPDYNAMICS_AGENT_ACCESS_KEY}' \| base64 -d \| wc -c` | key present; re-create Secret with the controller UI key |
| No tier/node in controller UI | agent never started or app name mismatch | `$OC logs $POD \| head -50` | check `/opt/appdynamics/logs/` | tier `agent-shield-tier` appears in the UI |
| `Couldn't find Agent classes on boot classpath`, JAR ≈185 KB | **stub agent** mounted via ConfigMap instead of the full tree (§0a) | `$OC exec $POD -- ls -lh /opt/appdynamics/agent/ver*/lib/appagent.jar` | rebuild image with unpacked agent at `/opt/appdynamics/agent`, `chmod -R a+rwX` | `appagent.jar` ≈11 MB present; registration line in logs |
| App can't start / Redis connection refused, telemetry emit failing | Redis StatefulSet scaled to 0 or Service selector ≠ pod labels | `$OC get endpoints agentshield-redis`; `$OC get statefulset redis` | `oc scale statefulset/redis --replicas=1`; fix Service selector to `app: redis` | endpoints populated, app health `UP`, agent registers |
| Collector CrashLoopBackOff | bad collector config or missing env | `$OC logs deployment/dynatrace-otlp-collector` | `$OC get cm dynatrace-collector-config -o yaml` | config parses; `DYNATRACE_API_URL` and `DT_API_TOKEN` set |
| Collector exports fail `401`/`403` | token invalid or missing ingest scopes | check token scopes in Dynatrace | `$OC logs deployment/dynatrace-otlp-collector \| grep -i error` | token has `openTelemetryTrace.ingest` + `metrics.ingest` |
| No data in Dynatrace | wrong OTLP base URL (missing `/api/v2/otlp`) | check ConfigMap value | `curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Api-Token $DT_API_TOKEN" "$DYNATRACE_API_URL/v1/traces"` | URL ends with `/api/v2/otlp` |
| OTLP accepted but spans missing | service not exporting / wrong protocol | `curl localhost:4318/v1/traces` test | check app `MANAGEMENT_OTLP_TRACING_ENDPOINT` and that **both** `micrometer-tracing-bridge-otel` **and** `opentelemetry-exporter-otlp` are on the classpath | app points at `dynatrace-otlp-collector:4318/v1/traces` (HTTP); `:4317` is gRPC and Micrometer speaks HTTP/protobuf. Verify via collector metrics (`otelcol_receiver_accepted_spans` must rise with app traffic) |
| Rollout stuck, `ReplicaSetCreateError … exceeded quota: count/replicasets.apps` | namespace ReplicaSet quota (30) consumed by dead RSs from repeated rollouts | `oc get rs --no-headers \| wc -l` (30 = full) | delete zero-replica RSs: `oc get rs -o json \| … spec.replicas==0 … \| xargs oc delete rs` | quota headroom restored; pending rollouts complete |

## 7. Roll back

```bash
oc -n $NS patch configmap agentshield-config --type merge \
  -p '{"data":{"APPDYNAMICS_ENABLED":"false","DYNATRACE_ENABLED":"false"}}'
oc apply -k deploy/kubernetes/overlays/prod   # or the overlay you normally use
$OC rollout restart deployment/gateway-java deployment/mcp-server
```

## 8. Verified state (2026-12-30, `acjoyner-dev`)

End-to-end confirmed in the UIs, not just in cluster logs:

| Signal | Evidence |
|---|---|
| AppDynamics | `gateway-java` + `mcp-server` registered under `agent-shield` (196112) / `agent-shield-tier`; nodes visible in controller |
| Splunk HEC | `POST https://agentshield-splunk:8088/services/collector/event` → `200`, `ssl_verify=0` against the AgentShield CA |
| Dynatrace | Collector accepting on `:4318` and exporting with 0 failed/refused spans; services visible in Distributed Tracing/Services |

Commits: `a63a91e` (agent baked into Dockerfiles), `f77b9cc` (env/CA wiring),
`c736982` (Dynatrace instrumentation), `eabd6c4` (OTLP exporter dep + `:4318`).

**Still outstanding (operator action):** rotate the `dt0s16…` platform token that was
pasted into chat during setup for a scoped `dt0c01…` ingest token
(`openTelemetryTrace.ingest` + `metrics.ingest`), patch `agentshield-secrets`, restart the
collector, then revoke the old token — see §5 note. Re-verify afterwards that
`otelcol_exporter_send_failed_spans` stays 0.
