# OpenShift Deployment Runbook for AgentShield

## Prerequisites

```bash
# Log in to the cluster
oc login --token=<TOKEN> --server=https://api.rm2.thpm.p1.openshiftapps.com:6443

# Verify access
oc whoami
oc project agentshield
```

## Common Failure Modes in Large Scale Apps

### 1. Pod CrashLoopBackOff
**Symptom**: Pod restarts repeatedly.
**Causes**: Missing env vars, bad image, OOM kill, failed health probe.
**Debug**:
```bash
oc get pods -n agentshield
oc describe pod <pod-name> -n agentshield
oc logs <pod-name> -n agentshield --previous
```

### 2. ImagePullBackOff
**Symptom**: Pod stuck pulling image.
**Causes**: Wrong image name, missing registry auth, image not pushed.
**Debug**:
```bash
oc describe pod <pod-name> -n agentshield | grep -i image
oc get is -n agentshield
```
**Fix**: Rebuild and push the image, or correct the image reference in the deployment.

### 3. OOMKilled
**Symptom**: Pod terminated with exit code 137.
**Causes**: Memory limit too low, memory leak.
**Debug**:
```bash
oc describe pod <pod-name> -n agentshield | grep -i oom
oc top pod <pod-name> -n agentshield
```
**Fix**: Raise the memory limit or fix the leak.

### 4. HPA Not Scaling
**Symptom**: Replicas stay at minimum under load.
**Causes**: Metrics server unavailable, resource requests not set, target threshold too high.
**Debug**:
```bash
oc get hpa -n agentshield
oc describe hpa <hpa-name> -n agentshield
oc top pods -n agentshield
```

### 5. Route 503 Service Unavailable
**Symptom**: External request returns 503.
**Causes**: No ready pods, wrong service selector, pod not passing readiness probe.
**Debug**:
```bash
oc get route -n agentshield
oc get endpoints -n agentshield
oc get pods -n agentshield -l app=gateway-python
```

### 6. PVC Pending
**Symptom**: PersistentVolumeClaim stuck in Pending.
**Causes**: No matching StorageClass, insufficient capacity.
**Debug**:
```bash
oc get pvc -n agentshield
oc describe pvc <pvc-name> -n agentshield
oc get sc
```

### 7. Secret Not Found
**Symptom**: Pod fails to start, env var missing.
**Causes**: Secret not created, wrong name, missing key.
**Debug**:
```bash
oc get secret -n agentshield
oc describe secret agentshield-secrets -n agentshield
```

### 8. Crash on ConfigMap Change
**Symptom**: Pod restarts after ConfigMap update.
**Causes**: App does not reload config; needs restart.
**Fix**:
```bash
oc rollout restart deployment/gateway-python -n agentshield
```

### 9. Network Policy Blocking Traffic
**Symptom**: Service to service calls fail.
**Debug**:
```bash
oc get networkpolicy -n agentshield
oc describe networkpolicy <name> -n agentshield
```

### 10. Node Pressure / Eviction
**Symptom**: Pods evicted.
**Causes**: Node out of memory or disk.
**Debug**:
```bash
oc describe node <node-name>
oc get events -n agentshield --sort-by='.lastTimestamp'
```

## Build and Push Images

```bash
# Set the registry
REGISTRY=image-registry.openshift-image-registry.svc:5000
NAMESPACE=agentshield

# Build Python gateway
docker build -t $REGISTRY/$NAMESPACE/gateway-python:latest -f gateway/Dockerfile .
docker push $REGISTRY/$NAMESPACE/gateway-python:latest

# Build Java gateway
cd java-services/gateway-java
./mvnw -DskipTests package
docker build -t $REGISTRY/$NAMESPACE/gateway-java:latest .
docker push $REGISTRY/$NAMESPACE/gateway-java:latest
cd ../..

# Build MCP server
cd java-services/mcp-server
./mvnw -DskipTests package
docker build -t $REGISTRY/$NAMESPACE/mcp-server:latest .
docker push $REGISTRY/$NAMESPACE/mcp-server:latest
cd ../..

# Build portal
cd portal-frontend
npm ci
npm run build
docker build -t $REGISTRY/$NAMESPACE/portal:latest .
docker push $REGISTRY/$NAMESPACE/portal:latest
cd ..
```

## Deploy

```bash
# Create namespace
oc new-project agentshield 2>/dev/null || oc project agentshield

# Apply base manifests
oc apply -k deploy/kubernetes/base

# Apply production overlay
oc apply -k deploy/kubernetes/overlays/prod

# Watch rollout
oc rollout status deployment/gateway-python -n agentshield
oc rollout status deployment/gateway-java -n agentshield
oc get pods -n agentshield -w
```

## Scaling

```bash
# Manual scale
oc scale deployment/gateway-python --replicas=3 -n agentshield

# Check HPA
oc get hpa -n agentshield
oc describe hpa gateway-python -n agentshield

# Autoscale (if not using HPA manifest)
oc autoscale deployment/gateway-python --min=2 --max=10 --cpu-percent=70 -n agentshield
```

## Debugging

```bash
# Logs
oc logs -f deployment/gateway-python -n agentshield
oc logs -f deployment/gateway-python -n agentshield --previous

# Exec into pod
oc exec -it <pod-name> -n agentshield -- /bin/sh

# Port forward for local testing
oc port-forward svc/gateway-python 8000:8000 -n agentshield

# Events
oc get events -n agentshield --sort-by='.lastTimestamp' | tail -20

# Resource usage
oc top pods -n agentshield
oc top nodes
```

## Teardown

```bash
# Delete everything
oc delete -k deploy/kubernetes/overlays/prod
oc delete -k deploy/kubernetes/base

# Or delete the namespace (removes all resources)
oc delete project agentshield
```

## AppDynamics Agent Configuration

Environment variables to inject into gateway deployments:

```yaml
env:
  - name: APPDYNAMICS_CONTROLLER_HOST_NAME
    valueFrom:
      secretKeyRef:
        name: agentshield-secrets
        key: APPDYNAMICS_CONTROLLER_HOST_NAME
  - name: APPDYNAMICS_CONTROLLER_PORT
    value: "443"
  - name: APPDYNAMICS_CONTROLLER_SSL_ENABLED
    value: "true"
  - name: APPDYNAMICS_ACCOUNT_NAME
    valueFrom:
      secretKeyRef:
        name: agentshield-secrets
        key: APPDYNAMICS_ACCOUNT_NAME
  - name: APPDYNAMICS_ACCOUNT_ACCESS_KEY
    valueFrom:
      secretKeyRef:
        name: agentshield-secrets
        key: APPDYNAMICS_ACCOUNT_ACCESS_KEY
  - name: APPDYNAMICS_APPLICATION_NAME
    value: "AgentShield"
  - name: APPDYNAMICS_TIER_NAME
    value: "gateway-python"
  - name: APPDYNAMICS_NODE_NAME
    valueFrom:
      fieldRef:
        fieldPath: metadata.name
```

Init container for the Java agent (gateway-java):

```yaml
initContainers:
  - name: appd-agent
    image: docker.io/appdynamics/java-agent:latest
    volumeMounts:
      - name: appd-agent
        mountPath: /opt/appdynamics
volumes:
  - name: appd-agent
    emptyDir: {}
```

## Troubleshooting AppDynamics

```bash
# Check agent logs
oc logs <pod-name> -n agentshield | grep -i appd

# Verify controller connectivity
oc exec -it <pod-name> -n agentshield -- curl -k https://<controller>:443/controller/rest/applications

# Check agent status in controller UI
# Navigate to: Applications > AgentShield > Tiers > gateway-python > Nodes
```

## Future Fixes

- **Splunk alert_actions.conf allowedDomainList**: Splunk warns that `allowedDomainList` is empty in alert_actions.conf, allowing email alerts with search results to be sent to any domain. Configure it in `alert_actions.conf` or via Server Settings > Email Settings > Email Domains in Splunk Web. Tracked in `docs/scope/scope.md` Deferred list.
