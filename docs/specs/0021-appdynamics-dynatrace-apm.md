# 0021. AppDynamics and Dynatrace APM integration for AgentShield

**Date**: 2026-12-22
**Status**: Implemented — verified end-to-end in `acjoyner-dev` on 2026-12-30 (see runbook §0a/§8)
**Implementation (manifests):** `deploy/kubernetes/overlays/apm/` (Dynatrace OTLP collector + AppDynamics javaagent patches) with commands in `docs/runbooks/apm-appdynamics-dynatrace.md`.

> **Implementation notes (2026-12-30):** AC-1 is met by baking the *full* unpacked agent
> tree into the JVM service images (`COPY appdynamics-agent /opt/appdynamics/agent`,
> staged by `scripts/stage-appd-agent.sh`), not by mounting a single JAR — the commonly
> distributed 185 KB `javaagent.jar` is only the bootstrap stub. AC-3 additionally
> required the `opentelemetry-exporter-otlp` dependency alongside
> `micrometer-tracing-bridge-otel` (the bridge alone exports nothing) and the HTTP
> receiver port (`:4318`, not gRPC `:4317`). One operator action remains: rotate the
> Dynatrace platform token pasted during setup for a scoped ingest token (runbook §8).

## Summary

This decision completes the AppDynamics/Dynatrace APM integration for AgentShield. It wires the APM agents into the existing OpenShift deployment without changing the Splunk log pipeline or the Prometheus metrics stack from Spec 0018. JVM services get the AppDynamics javaagent attached at startup, and services that report over OTLP get a Dynatrace OTel collector deployment that exports traces and metrics to Dynatrace. APM credentials are stored in Kubernetes Secrets, and the integration is feature flagged so it can be enabled or disabled per service.

## Context

Spec 0017 chose AppDynamics as the APM platform: application performance monitoring, transaction tracing, and infrastructure monitoring for pods and nodes. Spec 0018 kept the statement "AppDynamics remains for APM and transaction tracing" and deferred metrics to Prometheus, while Splunk remains the log backend. The current AgentShield deployment has no APM agent injection: the base ConfigMap only sets `DYNATRACE_ENABLED: "false"` (deploy/kubernetes/base/configmap.yaml:29) and defines no APM access key entries.

Two evidence paths exist in the wider workspace:

- AppDynamics and Dynatrace tokens are handled as Secrets in the ResilientFulfillmentService docs (`APPDYNAMICS_AGENT_ACCESS_KEY`, `DT_TENANTTOKEN` in infra/k8s/README.md).
- The enterprise-agent-engine has a working Dynatrace path: `src/telemetry/dynatrace/otel_collector_config.yaml` runs an OTel collector with an `otlp` receiver (gRPC 4317, HTTP 4318) and an `otlphttp/dynatrace` exporter using an `Api-Token` header, plus a Python tracer that exports spans to the Dynatrace OTLP endpoint with `DT_API_TOKEN`.

The forces are: complete the APM story left half done in Spec 0017, reuse the proven Dynatrace OTel collector pattern instead of inventing a new ingestion path, keep credentials out of git (ConfigMap vs Secret split), and keep the change additive so Splunk and Prometheus from Specs 0018/0020 keep working.

## Requirements

**User stories**:
- As an operator, I want the Java services (gateway-java, mcp-server) to attach the AppDynamics javaagent so transaction traces and metrics flow to AppDynamics.
- As an operator, I want a Dynatrace OTel collector deployed in the agent-shield namespace so services can export OTLP traces and metrics to Dynatrace.
- As a developer, I want APM credentials in Kubernetes Secrets only, so no access key is committed in plaintext.
- As an operator, I want the integration toggleable per service via configuration, so local Docker Compose and cluster deploys can differ.

**Acceptance criteria** (each independently checkable):

- **AC-1**: Every JVM service (gateway-java, mcp-server) has the AppDynamics javaagent attached via a `-javaagent:...appdynamics-agent.jar` argument and connects to the AppDynamics controller.
- **AC-2**: The Dynatrace OTel collector is deployed in the `agentshield` namespace with an `otlp` receiver on 4317/4318 and an `otlphttp/dynatrace` exporter configured from the Dynatrace environment URL and API token.
- **AC-3**: Services that opt in emit OTLP traces and metrics to the collector, and the collector exports them to Dynatrace.
- **AC-4**: APM credentials live in Kubernetes Secrets, never in the ConfigMap: `APPDYNAMICS_AGENT_ACCESS_KEY` for AppDynamics, and the Dynatrace token for Dynatrace.
- **AC-5**: The integration is disabled by default (feature flags), so existing deployments are unchanged until explicitly enabled.
- **AC-6**: Splunk log shipping and Prometheus metrics endpoints are not changed by this spec.
- **AC-7**: Tenant identifiers and PII are not attached to APM spans or metrics attributes.

## Options considered

### Option 1: AppDynamics javaagent attach + Dynatrace OTel collector
Attach the AppDynamics javaagent to JVM services and deploy an OTel collector for Dynatrace OTLP export.

**Pros**: matches the AppDynamics decision in Spec 0017 and the "AppDynamics remains for APM" statement in Spec 0018; reuses the proven Dynatrace OTel collector pattern from enterprise-agent-engine; credentials stay in Secrets; no application rewrite beyond standard agent/config injection.

**Cons**: two APM backends to operate unless later consolidated; the Dynatrace collector is extra cluster surface (ports 4317/4318, config, token).

### Option 2: Dynatrace OTel collector only
**Pros**: one APM backend. **Cons**: contradicts "AppDynamics remains for APM and transaction tracing" (Specs 0017/0018) and the ResilientFulfillment references.

### Option 3: AppDynamics javaagent only
**Pros**: smallest change. **Cons**: leaves the Dynatrace evidence (enterprise-agent-engine collector config, token references) unused.

### Option 4: Keep APM disabled
**Pros**: zero risk. **Cons**: the APM needs from Specs 0017/0018 are not met.

## Decision

**Chosen option**: Option 1 — AppDynamics javaagent attach + Dynatrace OTel collector.

Use the AppDynamics javaagent for the JVM services because AppDynamics is the chosen APM platform in Specs 0017/0018, and use a Dynatrace OTel collector (modeled on `enterprise-agent-engine/src/telemetry/dynatrace/otel_collector_config.yaml`) for services that export OTLP. Keep both behind feature flags and put APM credentials in Secrets, not the ConfigMap. Splunk and Prometheus are untouched.

Specific calls:

- AppDynamics javaagent is attached via deployment args or an init container using `-javaagent`; the access key comes from the `APPDYNAMICS_AGENT_ACCESS_KEY` Secret.
- The Dynatrace collector runs in the `agentshield` namespace with an `otlp` receiver (gRPC 4317, HTTP 4318) and an `otlphttp/dynatrace` exporter using the Dynatrace environment URL and API token from a Secret.
- The existing ConfigMap flag `DYNATRACE_ENABLED` is the Dynatrace switch; a new `APPDYNAMICS_ENABLED` flag controls the AppDynamics javaagent. Default is disabled.
- Dynatrace env var naming is unified on `DT_API_TOKEN` and `DYNATRACE_API_URL` per the enterprise-agent-engine convention (see open questions).

## Rationale

The forces are completeness and reuse. Spec 0017 already committed to AppDynamics agents for the JVM services and a controller for infrastructure metrics; Spec 0018 committed to AppDynamics remaining for APM and transaction tracing. The enterprise-agent-engine already contains a working Dynatrace collector configuration, so reusing it avoids a second, divergent ingestion path. Credentials in Secrets match the ResilientFulfillment k8s README rule (tokens are Secrets, not ConfigMap). Feature flags keep the slice additive, so the Splunk and Prometheus decisions from Specs 0018/0020 are not disturbed.

## Feature design

**Workloads**:

| Workload | Kind | Agent / exporter | Credentials | Notes |
|---|---|---|---|---|
| gateway-java, mcp-server | Deployment | AppDynamics javaagent (`-javaagent`) | `APPDYNAMICS_AGENT_ACCESS_KEY` (Secret) | JVM services only |
| gateway-python, portal, others | Deployment | optional OTel SDK OTLP exporter | Dynatrace token (Secret) | Opt-in |
| dynatrace-otlp-collector | Deployment | OTel collector | Dynatrace token (Secret) | otlp receiver 4317/4318, otlphttp/dynatrace exporter |

**Key invariants**:
- APM credentials exist only in Secrets, never in the ConfigMap or git.
- Default is disabled: no agent, no collector, no OTLP export unless the flag is set.
- Splunk log shipping is unchanged; logs still go to Splunk via `SPLUNK_HEC_URL`.
- Prometheus metrics endpoints from Spec 0018 are unchanged.
- No tenant IDs or PII are added as attributes on APM spans or metrics.

**Security model**: APM access keys and the Dynatrace token are stored in Kubernetes Secrets and injected as environment variables. The Dynatrace collector uses the token only in its exporter headers. No APM endpoint is exposed via Routes; the collector listens on cluster-internal ports behind a ClusterIP Service.

**Configuration required**:
- `APPDYNAMICS_ENABLED`: `"false"` (default) in the ConfigMap.
- `DYNATRACE_ENABLED`: `"false"` (default) in the ConfigMap.
- `APPDYNAMICS_AGENT_ACCESS_KEY`: Secret with the AppDynamics agent access key.
- Dynatrace token Secret (name TBD, see open questions).
- `DYNATRACE_API_URL` / `DT_API_TOKEN` for the collector exporter.
- AppDynamics controller host/port settings if not using the default controller.

**Critical test scenarios** (each maps to an acceptance criterion):
- Happy path: enable both flags, apply the overlay, verify JVM services start with the javaagent and the collector pod runs (AC-1, AC-2, AC-5).
- OTLP export: send a test trace to the collector, verify Dynatrace ingestion (AC-3).
- Secrets: no APM token appears in the ConfigMap or git (AC-4).
- No regression: with flags off, all services deploy and Splunk/Prometheus behave as before (AC-5, AC-6).

## Consequences

**Positive**: JVM services get AppDynamics transaction tracing; Dynatrace ingestion follows the proven OTel collector pattern; APM credentials live in Secrets.

**Negative / tradeoffs**: two APM backends to operate unless later consolidated; the Dynatrace collector adds ports 4317/4318 and a token to manage; java agent version and per-service configuration must be maintained.

**Neutral**: Splunk (logs) and Prometheus (metrics) from Specs 0018/0020 remain in force; the Docker Compose local path is unchanged (flags default off).

## Follow-up

- [ ] Decide whether AppDynamics and Dynatrace are alternatives or complementary, and consolidate on one.
- [ ] Unify Dynatrace env var names (`DT_TENANTTOKEN`, `DT_API_TOKEN`, `DYNATRACE_API_TOKEN`).
- [ ] Decide whether the Dynatrace OTel collector is deployed in agent-shield or shared from enterprise-agent-engine.
- [ ] Add per-service AppDynamics tier names (pattern from Spec 0017).
- [ ] Evaluate Sealed Secrets / External Secrets for the APM tokens.

## Open questions

1. Are AppDynamics and Dynatrace alternatives or complementary? Specs 0017/0018 lean AppDynamics; the Dynatrace collector evidence suggests both are wired.
2. Which Dynatrace env var names become canonical?
3. Which services get OTLP exporters, and is Dynatrace opt-in per service?
4. Is the AppDynamics javaagent jar versioned in the images or injected via init container?
5. Do APM traces also flow to Splunk, or is Splunk logs only?
6. Is infrastructure monitoring (Spec 0017 AC-8) in scope here or a separate spec?
