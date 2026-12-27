# 0017. Container orchestration on OpenShift with autoscaling and AppDynamics observability

**Date**: 2026-10-29
**Status**: Proposed

## Summary

This decision moves AgentShield from a single node Docker Compose stack to a Kubernetes deployment on OpenShift, with horizontal autoscaling for the stateless services and AppDynamics for application and infrastructure monitoring. The goal is to let the platform scale out under load and give operators real visibility into performance and failures. Redis and Splunk keep persistent storage so data survives pod restarts, and OpenShift Routes expose the portal and APIs externally.

## Context

AgentShield currently runs as a fixed set of containers on one host through `docker-compose.yml`: Redis, two gateways, an MCP server, Splunk, Tripwire, and the portal. That shape cannot scale out, has no self healing beyond container restarts, and offers no central metrics or tracing beyond Splunk logs. As traffic grows, the gateways become the bottleneck, and there is no way to see which endpoint is slow or why.

The move must preserve the existing behaviour: the same images, the same environment variables, the same tenant isolation, and the same data. It must also avoid a big bang rewrite of the application code. The cluster is an OpenShift instance the team already has access to, and the team is small, so the manifests should stay readable and operable without a dedicated platform engineering function.

AppDynamics is the chosen observability platform because the team wants application performance monitoring with transaction tracing and code level diagnostics, plus infrastructure monitoring for pods and nodes. A controller must be provisioned because none exists yet. Prometheus and Grafana remain a future option and are not part of this slice.

## Requirements

**User stories**:
- As an operator, I want to deploy AgentShield to OpenShift so that services self heal and scale without manual intervention.
- As an operator, I want horizontal autoscaling on the gateways so that traffic spikes do not degrade latency.
- As an operator, I want AppDynamics dashboards so that I can see transaction traces, error rates, and resource usage.

**Acceptance criteria** (the contract, each criterion is IDed and independently checkable):
- **AC-1**: All services (redis, gateway-python, gateway-java, mcp-server, portal, splunk, tripwire) deploy to the `agentshield` namespace and reach Ready state.
- **AC-2**: Stateless services (gateway-python, gateway-java, mcp-server, portal) have HorizontalPodAutoscaler resources that scale between a minimum and maximum replica count based on CPU utilisation.
- **AC-3**: Redis, Splunk, and Tripwire use PersistentVolumeClaims so their data survives pod restarts. The storage design, claim sizes, Splunk CA sharing, and Tripwire identity are specified in [Spec 0020](0020-openshift-persistent-storage.md).
- **AC-4**: External traffic reaches the portal and the Python gateway through OpenShift Routes.
- **AC-5**: Container images are built and pushed to the OpenShift internal registry, and deployments reference those images.
- **AC-6**: Resource requests and limits are set on every container so the scheduler can place pods and prevent runaway usage.
- **AC-7**: AppDynamics agents are injected into gateway-python and gateway-java so transaction traces and metrics flow to a provisioned controller.
- **AC-8**: A machine agent or cluster agent reports pod and node metrics to the same controller.
- **AC-9**: Secrets (Auth0, Splunk, Stripe, API key salt) are stored in a Kubernetes Secret and injected as environment variables, never committed in plaintext.
- **AC-10**: The deployment can be applied with a single command (`oc apply -k deploy/kubernetes/overlays/prod` or equivalent) and torn down cleanly.

## Options considered

### Option 1: Kubernetes manifests with Kustomize overlays

Plain YAML manifests organised into a base directory plus per environment overlays using Kustomize. No Helm, no templating engine beyond Kustomize.

**Pros**:
- Readable and reviewable in git, no extra tooling beyond kubectl/oc.
- Kustomize is built into kubectl and OpenShift, so no separate install.

**Cons**:
- More verbose than Helm for complex templating.
- Secret management still manual unless paired with Sealed Secrets or External Secrets.

### Option 2: Helm charts

Package the whole stack as a Helm chart with values files per environment.

**Pros**:
- Templating and packaging make multi environment deploys easier.
- Large ecosystem of existing charts for Redis, Splunk, etc.

**Cons**:
- Adds Helm as a dependency and a learning curve.
- Chart templating can obscure what actually gets applied.

### Option 3: OpenShift Templates / BuildConfigs

Use OpenShift native Templates and in cluster image builds.

**Pros**:
- Native to OpenShift, supports source to image builds.
- Integrated with the internal registry.

**Cons**:
- OpenShift specific, harder to port to generic Kubernetes.
- Templates are less composable than Kustomize.

## Decision

**Chosen option**: Option 1: Kubernetes manifests with Kustomize overlays

Keep the deployment as plain YAML with Kustomize overlays. The team is small, the manifests must stay readable, and kubectl/oc already ship Kustomize. Helm can be adopted later if templating needs grow.

## Rationale

The forces here are team size and operability. A small team running a multi service stack on OpenShift needs manifests it can read and diff in a pull request, not a templating layer it has to learn. Kustomize is already available through oc and kubectl, so it adds no new tool. The internal registry handles image storage without an external service. AppDynamics agents are injected via init containers and environment variables, which works identically on any Kubernetes distribution, so the manifests stay portable even though the primary target is OpenShift.

## Feature design

**Data model sketch**:
No new application data model. The deployment introduces Kubernetes resources: Namespace, ConfigMap, Secret, Deployment, StatefulSet, Service, Route, PersistentVolumeClaim, HorizontalPodAutoscaler. Redis and Splunk data live on PersistentVolumes.

**State transitions**:
Not applicable.

**API surface**:
No new application endpoints. OpenShift Routes expose the existing portal (port 4200) and Python gateway (port 8000).

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| Image reference | `image:port/agentshield/gateway-python:tag` | OpenShift internal registry |
| Replica count | Current replicas vs desired | HorizontalPodAutoscaler status |
| AppDynamics controller URL | `APPDYNAMICS_CONTROLLER_HOST_NAME` | Secret / ConfigMap |
| Route hostname | `agentshield.apps.<cluster>` | OpenShift Route spec |

**Key invariants**:
- Every container has CPU and memory requests and limits.
- Secrets are never stored in plaintext in git; use a Secret manifest with placeholders or Sealed Secrets.
- Redis and Splunk data persist across pod restarts via PVCs.
- Stateless services scale horizontally; stateful services (redis, splunk) do not.

**Security model**:
Secrets injected via Kubernetes Secret as environment variables. Service accounts with minimal RBAC. Network policies optional but recommended to restrict pod to pod traffic. AppDynamics controller credentials stored in the same Secret.

**Configuration required**:
- `APPDYNAMICS_CONTROLLER_HOST_NAME`: AppDynamics controller hostname
- `APPDYNAMICS_CONTROLLER_PORT`: controller port (usually 443)
- `APPDYNAMICS_CONTROLLER_SSL_ENABLED`: true
- `APPDYNAMICS_ACCOUNT_NAME`: account name
- `APPDYNAMICS_ACCOUNT_ACCESS_KEY`: access key (secret)
- `APPDYNAMICS_APPLICATION_NAME`: AgentShield
- `APPDYNAMICS_TIER_NAME`: per service (gateway-python, gateway-java, etc.)
- `APPDYNAMICS_NODE_NAME`: auto or pod name

**Critical test scenarios**:
- Happy path: apply manifests, all pods reach Ready, Routes respond, verifies **AC-1**, **AC-4**, **AC-10**
- Scaling: generate load, HPA scales replicas up, load drops, scales down, verifies **AC-2**
- Persistence: delete redis pod, data survives, verifies **AC-3**
- Auth: unprivileged user cannot create resources, verifies **AC-9**
- Monitoring: AppDynamics controller shows transaction traces and node metrics, verifies **AC-7**, **AC-8**

## Build plan

1. Create the base manifests: namespace, configmap, secret, redis StatefulSet + service + PVC, gateway-python deployment + service + HPA, gateway-java deployment + service + HPA, mcp-server deployment + service + HPA, portal deployment + service + HPA, splunk deployment + service + PVC, tripwire deployment, verifies **AC-1**, **AC-3**, **AC-5**, **AC-6**, **AC-9**
2. Add OpenShift Routes for the portal and Python gateway, verifies **AC-4**
3. Add Kustomize overlays (dev and prod) with environment specific values, verifies **AC-10**
4. Add AppDynamics agent init containers and environment variables to gateway-python and gateway-java, verifies **AC-7**
5. Add the AppDynamics cluster agent or machine agent for infrastructure metrics, verifies **AC-8**
6. Add a deployment script (`deploy/kubernetes/deploy.sh`) that builds images, pushes to the internal registry, and applies the overlay, verifies **AC-5**, **AC-10**
7. Document the deployment process in README, verifies **AC-10**

## Consequences

**Positive**:
- Services self heal and scale horizontally under load.
- Persistent data survives pod restarts.
- Operators get application and infrastructure visibility through AppDynamics.
- Deployment is reproducible and version controlled.

**Negative / tradeoffs**:
- More operational complexity: cluster access, image registry, secret management.
- Cost of running the cluster and the AppDynamics controller.
- Manifests must be kept in sync with docker-compose for local development.

**Neutral**:
- Docker Compose remains the local development path.
- Prometheus and Grafana are deferred to a future spec.

## Follow-up

- [ ] Add Prometheus metrics and Grafana dashboards as a separate spec.
- [ ] Evaluate Sealed Secrets or External Secrets for secret management.
- [ ] Add network policies to restrict pod to pod traffic.
- [ ] Set up CI/CD pipeline to build and deploy on merge.
- [ ] Add liveness and readiness probes tuned per service.
- [ ] Consider Helm if manifest templating needs grow.

## Migration plan

**Strategy**: strangler
**Phases**:
1. Build and push images to the OpenShift internal registry.
2. Apply base manifests to the cluster and verify all pods reach Ready.
3. Switch external traffic from compose to OpenShift Routes.
4. Decommission the compose stack once OpenShift is proven.
**Rollback**: revert the Route to point back at the compose host, or re apply the previous manifest version.
**Risks**: data migration from compose volumes to PVCs; secret rotation; cluster resource limits.

## References

**Project sources**:
- `docker-compose.yml` (the existing deployment definition)
- `gateway/Dockerfile` (the Python gateway image build)
- `java-services/gateway-java` and `java-services/mcp-server` (Java service builds)
- `portal-frontend` (Angular portal build)

**Practices & standards**:
- Kubernetes deployment best practices (resource requests/limits, probes, HPA)
- OpenShift Routes for external access
- AppDynamics agent injection patterns
