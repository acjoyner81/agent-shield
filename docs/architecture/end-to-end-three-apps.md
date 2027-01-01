# End-to-end: NexaBank + ResilientFulfillment + AgentShield

> **Status:** describes the system as verified against the repos and the
> `acjoyner-dev` OpenShift project on 2026-12-30. Sections marked *(today)*
> are observed running; *(design)* is documented intent in the respective
> READMEs that is not yet wired in the cluster.

These are three sibling systems by the same author, sharing one OpenShift
project, one internal image registry, one Splunk server, and one
observability doctrine — but **separate data planes and no request-level
coupling between them yet** (see §4 for exactly what is and isn't connected).

```mermaid
flowchart TB
  subgraph OC["OpenShift acjoyner-dev"]
    subgraph AgentShield
      P[portal :8080 route<br/>nginx: /api/python/ + catch-all /api/ → GP; /api/java/ → GJ] --> GJ[gateway-java :8080<br/>no external route · Auth0 JWT · routing · edge telemetry]
      GJ -->|"/api/v1/**, /v1/chat/**"| GP[gateway-python :8000<br/>LLM gateway · limits/budgets]
      GJ -->|"/mcp/**"| MCP[mcp-server :8081<br/>Spring AI MCP tools]
      GJ -. edge telemetry .-> AR[(agentshield-redis)]
      TA[telemetry-aggregator] -->|HEC :8088, CA-verified| SP[(Splunk)]
      GJ -. AppD agent .-> APPD[AppDynamics SaaS]
      GJ -. OTLP :4318 .-> DTc[dt collector] -.-> DT[Dynatrace jdq40853]
    end
    subgraph Fulfillment
      RF[resilient-fulfillment :8080 route<br/>orders · Resilience4j] --> FP[(fulfillment-postgres)]
      RF --> FR[(fulfillment-redis)]
    end
    SP -. web UI :8000 .-> U[user]
  end
  subgraph Local compose only today
    NB[NexaBank<br/>gateway :8080 · account :8081 · txn :8082<br/>notif :8083 · loan :8084 · ai-layer :8000<br/>Kafka · ActiveMQ · Eureka · Postgres]
  end
  NB -. design intent, not wired .-> GJ
  RF -. design intent, not wired .-> MCP
```

## 1. NexaBank — the banking domain core *(design; runs locally today)*

Full-stack retail banking microservices (`~/Documents/Projects/nexabank`,
Java 17 / Spring Boot 3.3.4, Angular UI :4200):

- **API Gateway :8080** — JWT validation, rate limiting, correlation IDs;
  `/api/auth` public, `/api/**` authenticated.
- **Account :8081** (customers, balances, JWT auth) · **Transaction :8082**
  (deposits/withdrawals/transfers, Saga pattern) · **Notification :8083**
  (Kafka consumer + ActiveMQ JMS dispatch) · **Loan :8084** (applications,
  AI credit scoring via the Python FastAPI **ai-layer :8000**).
- **Platform pieces:** Eureka :8761, Config Server :8888, Kafka :9092
  (`nexabank.*` topics), ActiveMQ Artemis :61616 (`nexabank.txn.evts`),
  PostgreSQL (accts/txns/notifs/loans DBs), Prometheus + Grafana.
- **Typical flow:** UI → gateway (JWT checked) → domain service → Postgres;
  transaction commits publish Kafka/ActiveMQ events → notification service
  dispatches. Loan scoring delegates to ai-layer over HTTP.

**Cluster status:** *not deployed* in `acjoyner-dev` (no NexaBank image stream
exists there) — it runs via its own `docker-compose.yml`. It is the intended
"production domain" the other two systems demonstrate capabilities for.

## 2. ResilientFulfillment — orders & resilience showcase *(deployed, running 2/2)*

Spring Boot 3 service (`~/Documents/Projects/ResilientFulfillmentService`)
whose README frames it as part of the NexaBank ecosystem: order fulfillment
with fault-tolerance patterns, plus a `agents/` Google-ADK multi-agent
operations network (database/inventory/fulfillment/orchestrator agents doing
cross-service health checks and STAR triage).

- **API :8080** — `POST /api/v1/orders` (dual-write: PostgreSQL ACID +
  Redis cache), `GET /api/v1/orders[/{orderNumber}]`, `/actuator/health`,
  `/actuator/prometheus`; interactive learning dashboard at `/` with
  one-click normal/failure/latency scenarios.
- **Resilience4j** circuit breaker + bulkhead in front of downstream calls;
  fallback paths emit `FALLBACK_PROCESSING` log events.
- **Cluster today:** running in `acjoyner-dev` at **2/2 replicas** (HPA
  min=max=2, CPU 70% / memory 80%); data plane is its own —
  `fulfillment-postgres` (`fulfillmentdb`, 1/1) and `fulfillment-redis` (1/1),
  its own ConfigMap/Secret
  (`DB_URL=jdbc:postgresql://fulfillment-postgres:5432/fulfillmentdb`,
  `REDIS_HOST=fulfillment-redis`). Verified: `/actuator/health` UP (db +
  redis), `/api/v1/orders` returns persisted orders,
  `/actuator/prometheus` emits JVM/HTTP metrics. Locally it runs with its
  own Postgres/Redis/**Splunk** compose stack (file-monitor ingestion of
  its Logback logs).

## 3. AgentShield — AI gateway, identity, MCP tools, telemetry platform *(deployed, the hub)*

The only system of the three whose job is to be *in front of and underneath*
the others. Components in `acjoyner-dev`:

- **portal :8080** (the only public AgentShield route) — Angular console:
  usage, keys/RBAC, load-test (`/admin`, Auth0 `admin:load_test`). Its nginx
  (`portal-frontend/nginx.conf`) reverse-proxies: `/api/java/` → gateway-java,
  `/api/python/` **and the catch-all `/api/`** → gateway-python (Authorization
  header passed through). So most browser API traffic reaches gateway-python
  *without* traversing gateway-java; only `/api/java/` (and in-cluster calls
  to the gateway-java Service) hit the Java edge.
- **gateway-java :8080** (**no external route** — reachable via portal's
  `/api/java/` proxy and in-cluster) — Spring Cloud Gateway: Auth0 JWT
  validation (audience/issuer), routing (`/api/v1/**` + `/v1/chat/**` →
  gateway-python, `/mcp/**` → mcp-server, `/` → portal-frontend), edge
  telemetry to Redis, downstream failure classification (502/504).
  AppDynamics full agent attached.
- **gateway-python :8000** — FastAPI LLM gateway: tenant rate limits, budgets,
  caching, audit/token-usage events → Redis telemetry stream. Also has a
  **direct external route** (`gateway-python-…`) — for testing/load-testing;
  production browser traffic arrives via the portal proxies above, and
  direct-route calls bypass gateway-java's edge Auth0 check (python enforces
  its own auth).
- **mcp-server :8081** — Spring AI MCP server; tools include a **Splunk log
  query tool** (SPL in, events out) and a compliance firewall-rule validator.
  Like gateway-java, it carries the AppDynamics agent and Micrometer OTLP
  tracing (both JVM services are instrumented today).
- **telemetry-aggregator** — drains the Redis telemetry stream and ships to
  Splunk HEC (`agentshield-splunk:8088`, AgentShield CA, verified).
- **Data plane:** `agentshield-redis` (rate-limit cache + telemetry stream),
  `agentshield-postgres` (PostgreSQL 15, `agentshield` DB — the target of
  gateway-python's `DATABASE_URL` for LiteLLM spend/admin features; deployed
  from `deploy/kubernetes/base/postgres.yaml`, distinct from Fulfillment's
  own `fulfillment-postgres`), Splunk (own StatefulSet, direct-boot under
  restricted SCC), Tripwire FIM.

## 4. How they work together — today vs design

### Wired today (verified in cluster)

| Link | Evidence |
|---|---|
| Co-residency | AgentShield + Fulfillment share project `acjoyner-dev` and the internal registry; each app keeps its **own** DB/Redis/Secrets (isolation by design) |
| Shared Splunk server | The cluster Splunk (`agentshield-splunk`, route `splunk-web`) is the HEC target for AgentShield's aggregator; Fulfillment's *local* stack has its own Splunk (file-monitor) — same server pattern, separate ingestion today |
| Pattern reuse | AgentShield Spec 0021's Dynatrace collector design was taken from the Fulfillment/enterprise-agent-engine evidence path; Fulfillment exposes Prometheus metrics for Dynatrace ActiveGate scraping |
| MCP → Splunk | AgentShield's MCP Splunk tool queries the shared Splunk — the natural query path for any app whose logs land there |

### Not wired (design intent, from the READMEs)

- No gateway routes between the apps: AgentShield's gateway routes only to
  its own python/MCP/portal backends; Fulfillment and NexaBank services do
  not call AgentShield (or each other) in the cluster today.
- NexaBank is **not deployed** to OpenShift yet (compose-local only).
- Fulfillment is running (2/2); its logs don't yet ship to the shared
  Splunk in-cluster.

### Natural integration points (proposed, in dependency order)

1. **Fulfillment → shared Splunk:** point its logback/HEC at
   `agentshield-splunk:8088` with the shared CA (same pattern as the
   aggregator) so the MCP Splunk tool and portal see fulfillment events.
2. **NexaBank → cluster:** deploy via the same binary-build pattern; its
   gateway already does JWT + rate limiting, aligning with AgentShield's
   Auth0 direction — candidates to converge on one identity provider.
3. **AI consolidation:** NexaBank's FastAPI ai-layer (loan scoring) and
   Fulfillment's ADK agents are exactly the workloads AgentShield's LLM
   gateway (budgets, caching, audit) and MCP tool host were built to front —
   e.g. expose fulfillment ops (health checks, order lookup) as MCP tools,
   route loan-scoring LLM calls through gateway-python's `/v1/chat`.
4. **Observability convergence:** Fulfillment/NexaBank JVM services get the
   same baked-in AppDynamics agent + OTLP tracing pattern AgentShield now
   uses (runbook §0a/§5), so one controller/tenant sees the whole ecosystem.

## 5. Observability matrix

| Signal | NexaBank | Fulfillment | AgentShield |
|---|---|---|---|
| Logs | Loki-style file logs (local) | Logback → own Splunk (local) / file path (cluster) | Redis stream → aggregator → shared Splunk HEC |
| Metrics | Prometheus + Grafana (compose) | `/actuator/prometheus` (Dynatrace ActiveGate) | Prometheus endpoint; DT via OTLP collector |
| Traces/APM | — | Dynatrace via metrics scraping | AppDynamics agent + Micrometer OTLP → Dynatrace (`jdq40853`)<br>• *mcp-server and gateway-java share this JVM + OTLP pattern* |

## 6. Ports & routes (cluster)

| App | Service | Port | External route | Notes |
|---|---|---|---|---|
| AgentShield | portal | 8080 | `portal-acjoyner-dev.apps.rm2.thpm.p1.openshiftapps.com` | Public Angular console |
| AgentShield | gateway-java | 8080 | — | **No external route**; reachable via portal's `/api/java/` proxy and in-cluster calls |
| AgentShield | gateway-python | 8000 | `gateway-python-acjoyner-dev.apps.rm2.thpm.p1.openshiftapps.com` | Direct route for testing/load-testing; production traffic arrives via portal proxies |
| AgentShield | mcp-server | 8081 | — | **No external route**; reachable via gateway-java `/mcp/**` proxy |
| AgentShield | agentshield-splunk | 8000 web / 8088 HEC | `splunk-web-acjoyner-dev.apps.rm2.thpm.p1.openshiftapps.com` | Shared HEC target (CA-verified) |
| Fulfillment | resilient-fulfillment-service | 8080 | `resilient-fulfillment-service-acjoyner-dev.apps.rm2.thpm.p1.openshiftapps.com` | Running 2/2 (HPA min=max=2) |
| NexaBank | — | — | — | Not deployed to OpenShift; compose-local only (§1) |
