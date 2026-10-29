# Microservices Design Patterns Applied to AgentShield

Source: https://www.geeksforgeeks.org/system-design/microservices-design-patterns/

## Core Patterns

### 1. API Gateway Pattern
AgentShield already uses this. The Java gateway (`gateway-java`) and Python gateway (`gateway-python`) act as API gateways, routing requests to MCP tools and applying cross cutting concerns (auth, rate limiting, telemetry). Keep this.

### 2. Database per Service Pattern
Each service owns its data store. Redis is shared today; consider splitting read models (usage summaries, telemetry) into separate stores later. For now, keep Redis as the shared cache and tenant registry, but scope keys by tenant and service.

### 3. Circuit Breaker Pattern
Add circuit breakers between gateway-python and mcp-server, and between gateway-java and Python. Prevent cascading failures when MCP or a model provider is down. Use a library like `pybreaker` (Python) or Resilience4j (Java).

### 4. Service Discovery Pattern
On Kubernetes/OpenShift, use Kubernetes Services and DNS for discovery. No separate registry needed. Services resolve each other by name (e.g. `agentshield-redis`, `agentshield-mcp-server`).

### 5. Event Sourcing Pattern
Telemetry events are already stored as a stream in Redis (`telemetry:queue`). Consider extending this to usage metering and billing events for auditability. Keep current state in hashes, events in streams.

### 6. CQRS Pattern
Separate read and write paths for usage data. Writes go through metering (roll up in Redis). Reads come from pre aggregated summaries. The admin dashboard reads aggregated counters, not raw events.

### 7. Saga Pattern
For multi step operations (e.g. key rotation with grace, tenant provisioning), use compensating actions. Key rotation already has a grace window; extend this pattern to billing and provisioning flows.

### 8. Strangler Fig Pattern
Use this for the Docker Compose to OpenShift migration. Run both in parallel, route traffic incrementally, retire compose once OpenShift is proven.

### 9. Bulkhead Pattern
Isolate tenant workloads. Rate limiting per tenant already acts as a bulkhead. Consider separate connection pools or thread pools per tenant tier to prevent noisy neighbour issues.

### 10. Sidecar Pattern
Use sidecars for cross cutting concerns: AppDynamics agent, log shipping, config reload. On Kubernetes, inject the AppDynamics agent as a sidecar or init container. Keep business logic in the main container.

## Deployment Patterns

### Service Instance per Container (chosen)
Each microservice runs in its own container, orchestrated by Kubernetes/OpenShift. This is the current target.

### Blue Green Deployment
Use for zero downtime releases. Maintain two environments (blue and green), deploy to green, test, then switch traffic via the OpenShift Route.

## Scaling Patterns

### Horizontal Scaling (chosen)
Add more pod replicas for stateless services (gateways, portal, MCP). Use HorizontalPodAutoscaler based on CPU and memory.

### Auto Scaling (chosen)
HPA with target CPU utilisation (e.g. 70%). Scales between min and max replicas automatically.

### Service Mesh (future)
Consider Istio or Linkerd for advanced traffic management, mutual TLS, and observability. Defer until the service count grows beyond the current set.

## Mapping to AgentShield Services

| Service | Pattern | Scaling | Storage |
|---|---|---|---|
| gateway-python | API Gateway, Circuit Breaker | Horizontal (HPA) | Stateless |
| gateway-java | API Gateway | Horizontal (HPA) | Stateless |
| mcp-server | Service Discovery | Horizontal (HPA) | Stateless |
| portal-frontend | API Gateway client | Horizontal (HPA) | Stateless |
| redis | Database per Service | Vertical (StatefulSet) | PVC |
| splunk | Event Sourcing sink | Vertical (StatefulSet) | PVC |
| tripwire | Sidecar (FIM) | Single replica | PVC |

## Recommended Additions

1. Add circuit breakers between gateway-python and mcp-server.
2. Inject AppDynamics as a sidecar or init container.
3. Use Kubernetes Services for service discovery (no extra registry).
4. Apply blue green deployments via OpenShift Routes for zero downtime.
5. Keep Docker Compose for local development; use strangler migration to OpenShift.
