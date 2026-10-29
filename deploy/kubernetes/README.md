# Kubernetes Deployment for AgentShield

See `docs/runbooks/openshift-deployment.md` for full commands and troubleshooting.

## Structure

- `base/`: common manifests (namespace, configmap, secret, deployments, services, PVCs, HPAs, routes)
- `overlays/dev/`: development-specific overrides
- `overlays/prod/`: production-specific overrides

## Quick Start

```bash
oc login --token=<TOKEN> --server=https://api.rm2.thpm.p1.openshiftapps.com:6443
oc new-project agentshield
oc apply -k deploy/kubernetes/overlays/prod
oc get pods -n agentshield -w
```

## Microservices Patterns

See `docs/architecture/microservices-patterns.md` for the patterns applied (API Gateway, Circuit Breaker, Service Discovery, etc.).
