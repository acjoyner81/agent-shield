# APM Runbook — AppDynamics & Dynatrace (Spec 0021)

Commands to enable, verify, and troubleshoot the APM integration for AgentShield.
The manifests live in `deploy/kubernetes/overlays/apm/`:
- AppDynamics javaagent patches for `gateway-java` and `mcp-server` (`gateway-java-appdynamics.yaml`, `mcp-server-appdynamics.yaml`)
- Dynatrace OTLP collector (`dynatrace-collector.yaml`)

All commands are copy-paste editable. Set these first:

```bash
NS=agentshield
OC="oc -n $NS"
APM_OVERLAY=deploy/kubernetes/overlays/apm
```

## 0. Prerequisites / artifacts

| Artifact | Where it goes | Notes |
|---|---|---|
| AppDynamics Java Agent (`appdynamics-agent.jar`) | inside the `gateway-java` / `mcp-server` image at `/opt/appdynamics/javaagent.jar` | download from the AppDynamics controller UI (or the agent zip); add `COPY appdynamics-agent.jar /opt/appdynamics/` to the Dockerfile |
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

# agent logs
$OC logs $POD | grep -i appdynamics | head -20
$OC exec $POD -- sh -c 'ls /opt/appdynamics/ && tail -50 /opt/appdynamics/logs/* 2>/dev/null | head -50'
```

Expected evidence: agent startup lines in the logs, no `Could not connect to controller`, and the tier/node appears in the AppDynamics controller UI within a couple of minutes.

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
#   OTEL_EXPORTER_OTLP_ENDPOINT=http://dynatrace-otlp-collector.agentshield:4317
#   OTEL_EXPORTER_OTLP_PROTOCOL=grpc
```

Expected evidence: the collector log shows the export without errors, and the span appears in Dynatrace under the `apm-smoke-test` service.

## 6. Work triage

| Symptom | Likely cause | First commands | Deeper commands | Expected evidence / fix |
|---|---|---|---|---|
| `JAVA_TOOL_OPTIONS` not set in pod | overlay not applied or patch target mismatch | `$OC exec $POD -- env \| grep JAVA_TOOL` | `oc get deploy gateway-java -o yaml \| grep -A3 JAVA_TOOL` | env present; if not, re-apply `oc apply -k $APM_OVERLAY` |
| Agent log: `Could not connect to controller` | wrong controller host/port/account or network | `$OC logs $POD \| grep -i appdynamics` | `$OC exec $POD -- env \| grep APPDYNAMICS`; `$OC exec $POD -- curl -sS -o /dev/null -w '%{http_code}' https://<controller>:` | `200`/`302` from controller; fix host/port/SSL |
| Agent log: `Invalid access key` / `401` | bad/rotated access key | check the Secret key exists | `$OC get secret agentshield-secrets -o jsonpath='{.data.APPDYNAMICS_AGENT_ACCESS_KEY}' \| base64 -d \| wc -c` | key present; re-create Secret with the controller UI key |
| No tier/node in controller UI | agent never started or app name mismatch | `$OC logs $POD \| head -50` | check `/opt/appdynamics/logs/` | tier `gateway-java` appears in the UI |
| Collector CrashLoopBackOff | bad collector config or missing env | `$OC logs deployment/dynatrace-otlp-collector` | `$OC get cm dynatrace-collector-config -o yaml` | config parses; `DYNATRACE_API_URL` and `DT_API_TOKEN` set |
| Collector exports fail `401`/`403` | token invalid or missing ingest scopes | check token scopes in Dynatrace | `$OC logs deployment/dynatrace-otlp-collector \| grep -i error` | token has `openTelemetryTrace.ingest` + `metrics.ingest` |
| No data in Dynatrace | wrong OTLP base URL (missing `/api/v2/otlp`) | check ConfigMap value | `curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Api-Token $DT_API_TOKEN" "$DYNATRACE_API_URL/v1/traces"` | URL ends with `/api/v2/otlp` |
| OTLP accepted but spans missing | service not exporting / wrong protocol | `curl localhost:4318/v1/traces` test | check app `OTEL_EXPORTER_OTLP_ENDPOINT` | app points at `dynatrace-otlp-collector:4317` |

## 7. Roll back

```bash
oc -n $NS patch configmap agentshield-config --type merge \
  -p '{"data":{"APPDYNAMICS_ENABLED":"false","DYNATRACE_ENABLED":"false"}}'
oc apply -k deploy/kubernetes/overlays/prod   # or the overlay you normally use
$OC rollout restart deployment/gateway-java deployment/mcp-server
```
