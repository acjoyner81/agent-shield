# 0018. Prometheus and Grafana observability for AgentShield

**Date**: 2026-10-29
**Status**: Proposed

## Summary

This decision adds Prometheus metrics to the AgentShield gateways and deploys Prometheus and Grafana on OpenShift for scraping, alerting, and dashboards. The goal is to give operators real time visibility into request rates, latency, error rates, and resource usage across all services, complementing the existing Splunk log pipeline and AppDynamics APM.

## Context

AgentShield currently relies on Splunk for logs and AppDynamics for APM. There is no metrics backend for time series data, no dashboards for request rates or latency percentiles, and no alerting on service health. Operators must dig through logs to understand performance trends. As the platform moves to OpenShift with autoscaling, metrics become essential to tune HPA thresholds and capacity.

Prometheus is the standard metrics backend for Kubernetes and integrates natively with OpenShift. Grafana provides the dashboard and alerting layer. Together they complement Splunk (logs) and AppDynamics (APM) without replacing either.

## Requirements

**User stories**:
- As an operator, I want Prometheus scraping all services so I can query metrics with PromQL.
- As an operator, I want Grafana dashboards so I can see request rates, latency, and error rates at a glance.
- As an operator, I want alerts so I am notified when a service degrades.

**Acceptance criteria** (the contract, each criterion is IDed and independently checkable):
- **AC-1**: The Python gateway exposes a `/metrics` endpoint in Prometheus format.
- **AC-2**: The Java gateway exposes a `/actuator/prometheus` endpoint in Prometheus format.
- **AC-3**: Prometheus is deployed on OpenShift and scrapes all services (gateways, redis, splunk, mcp, portal, nodes).
- **AC-4**: Grafana is deployed on OpenShift with persistent storage and pre configured datasources for Prometheus.
- **AC-5**: Grafana dashboards exist for request rate, latency percentiles (p50/p95/p99), error rate, and resource usage per service.
- **AC-6**: Alerting rules fire when error rate exceeds a threshold or a service is down.
- **AC-7**: ServiceMonitor or PodMonitor resources are used for scrape discovery on OpenShift.
- **AC-8**: Metrics do not leak tenant identifiers or PII.

## Options considered

### Option 1: Prometheus Operator + Grafana on OpenShift

Deploy the Prometheus Operator (kube-prometheus-stack) and Grafana in the same namespace, using ServiceMonitors for scrape discovery.

**Pros**:
- Native OpenShift integration, Operator manages lifecycle.
- ServiceMonitors make scrape config declarative.
- Large ecosystem of pre built dashboards.

**Cons**:
- Operator adds complexity and CRDs.
- Resource heavy for a small cluster.

### Option 2: Standalone Prometheus + Grafana

Deploy Prometheus and Grafana as standalone deployments with static scrape configs.

**Pros**:
- Simpler, no Operator or CRDs.
- Full control over configuration.

**Cons**:
- Manual scrape config updates when services change.
- No automatic service discovery.

### Option 3: OpenShift Monitoring (built in)

Use the OpenShift built in monitoring stack (Prometheus + Alertmanager + Grafana) and add custom ServiceMonitors.

**Pros**:
- Already running on the cluster, no new infra.
- Integrated with OpenShift RBAC.

**Cons**:
- Custom dashboards require Grafana instance or Thanos.
- Limited control over retention and scrape intervals.

## Decision

**Chosen option**: Option 1: Prometheus Operator + Grafana on OpenShift

Use the Prometheus Operator for declarative scrape discovery via ServiceMonitors, and deploy Grafana alongside it. The Operator handles lifecycle management and the ServiceMonitors keep scrape config in sync with services.

## Rationale

The forces are maintainability and discoverability. With multiple services scaling dynamically, static scrape configs become stale. ServiceMonitors let each service declare its own scrape endpoint, and the Operator reconciles them automatically. Grafana with persistent storage keeps dashboards across restarts. The resource cost is acceptable for the visibility gained, and the Operator is a well understood component on OpenShift.

## Feature design

**Data model sketch**:
No application data model. New Kubernetes resources: Prometheus, Grafana Deployment, ServiceMonitor, PodMonitor, ConfigMap (dashboards), PersistentVolumeClaim (Grafana), Secret (Grafana admin).

**State transitions**:
Not applicable.

**API surface**:
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/metrics` (python) | GET | none | Prometheus text | none (internal) | 500 |
| `/actuator/prometheus` (java) | GET | none | Prometheus text | none (internal) | 500 |

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| Request count | `http_requests_total` | Gateway middleware counter |
| Request latency | `http_request_duration_seconds` | Gateway middleware histogram |
| Error rate | `http_requests_total{status=~"5.."}` | Derived from request count |
| CPU usage | `container_cpu_usage_seconds_total` | cAdvisor (kubelet) |
| Memory usage | `container_memory_working_set_bytes` | cAdvisor (kubelet) |

**Key invariants**:
- Metrics endpoints are internal only, not exposed via Routes.
- No tenant IDs, user IDs, or PII in metric labels.
- Metric cardinality is bounded (no unbounded labels like request IDs).
- Scrape intervals are reasonable (15s default, not lower).

**Security model**:
Metrics endpoints accessible only within the cluster (ClusterIP services, no Routes). Grafana admin credentials stored in a Secret. RBAC limits who can view dashboards.

**Configuration required**:
- `PROMETHEUS_RETENTION`: how long to keep metrics (e.g. 15d)
- `GRAFANA_ADMIN_PASSWORD`: Grafana admin password (secret)
- `GRAFANA_PERSISTENT_STORAGE_SIZE`: PVC size for Grafana data

**Critical test scenarios**:
- Happy path: scrape `/metrics`, verify Prometheus format, verify Grafana dashboard renders, verifies **AC-1**, **AC-2**, **AC-4**, **AC-5**
- Discovery: add a new service, verify ServiceMonitor picks it up, verifies **AC-3**, **AC-7**
- Alert: simulate high error rate, verify alert fires, verifies **AC-6**
- Privacy: inspect metrics output, confirm no tenant IDs or PII, verifies **AC-8**

## Build plan

1. Add `prometheus-client` to Python gateway and expose `/metrics` endpoint, verifies **AC-1**
2. Add Micrometer Prometheus registry to Java gateway and expose `/actuator/prometheus`, verifies **AC-2**
3. Add middleware to record request count and latency histograms in both gateways, verifies **AC-1**, **AC-2**
4. Create ServiceMonitor manifests for all services, verifies **AC-3**, **AC-7**
5. Deploy Prometheus Operator (kube-prometheus-stack) to OpenShift, verifies **AC-3**
6. Deploy Grafana with persistent storage and pre configured Prometheus datasource, verifies **AC-4**
7. Create Grafana dashboards (request rate, latency, error rate, resource usage), verifies **AC-5**
8. Define alerting rules (error rate threshold, service down), verifies **AC-6**
9. Add manifests to the Kustomize overlays, verifies **AC-3**, **AC-4**
10. Document metrics and dashboards in README, verifies **AC-5**

## Consequences

**Positive**:
- Real time visibility into service performance and health.
- Data driven HPA tuning and capacity planning.
- Alerting reduces mean time to detection.

**Negative / tradeoffs**:
- Additional cluster resources for Prometheus and Grafana.
- Metric cardinality must be managed to avoid storage blowup.
- Two observability systems (Splunk + Prometheus) to maintain.

**Neutral**:
- AppDynamics remains for APM and transaction tracing.
- Splunk remains for log aggregation.

## Follow-up

- [ ] Add custom business metrics (tenant usage, model latency).
- [ ] Integrate Grafana alerting with a notification channel (Slack, email).
- [ ] Evaluate Thanos for long term metric storage.
- [ ] Add SLO/SLI definitions based on the collected metrics.

## Migration plan

**Strategy**: no migration needed
**Phases**:
1. Deploy Prometheus and Grafana alongside existing services.
2. Add metrics endpoints to gateways.
3. Configure ServiceMonitors and dashboards.
**Rollback**: Remove the monitoring stack; gateways continue to function without `/metrics`.
**Risks**: Metric cardinality explosion; storage capacity; alert fatigue.

## References

**Project sources**:
- `gateway/main.py` (existing FastAPI gateway)
- `java-services/gateway-java` (existing Spring Boot gateway)
- `deploy/kubernetes/` (existing Kustomize manifests)

**Practices & standards**:
- Prometheus best practices for metric naming and labels
- RED method (Rate, Errors, Duration) for service monitoring
- USE method (Utilization, Saturation, Errors) for resource monitoring
