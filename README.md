# AgentShield Enterprise

AgentShield is a multi tenant AI gateway and agent platform for small businesses that need predictable LLM costs, secure tool access, reliable model routing, and measurable answer quality.

The gateway is the single control point for tenant identity, quotas, keys, metering, and telemetry. Provider credentials stay behind the gateway, and MCP tools enforce authorization independently of the agent prompt.

## What is built today

| Area | State | Notes |
|---|---|---|
| Tenant auth | Built | Auth0 OIDC, JWT verification, namespaced tenant and permission claims |
| RBAC | Built | `tools:execute`, `logs:read`, `keys:write`, `billing:admin`, `telemetry:admin` |
| Rate limiting | Built | Per tenant token bucket in Redis, tier aware |
| Usage metering | Built | `/v1/usage/summary`, roll ups, dead letter queue, redrive |
| API keys | Built | Hashed store, rotation with a grace window, revocation tombstones |
| Public API | Built | Six contract paths, machine keys, OpenAPI filters in `/docs` |
| Admin dashboard | Built | Service health probes, tenant quality and failure counters |
| Telemetry to Splunk | Built | Verified TLS collector, aggregator, health evidence, capped DLQ |
| Java gateway and MCP | Built | Edge proxy with its own JWT check, Spring AI streamable MCP |
| Portal | Built | Angular control plane on port 4200 |
| Free model catalog | Built | Ten zero cost models, per tenant default model |
| Chat execution | Mock | The route resolves a model, applies guards, prices, and meters, then returns a stub completion. A real provider call is not wired yet. |
| Billing | Mock | `/v1/billing/checkout` and `/v1/billing/portal` are mock responses. Stripe is not live. |
| Self serve signup | Built | Public landing, derived tenant, lazy Redis provisioning on the first call |

## Repository layout

```text
agent-shield/
├── gateway/                 # FastAPI gateway (port 8000)
│   ├── main.py              # app wiring, chat route, telemetry, health
│   ├── auth.py              # JWT and API key verification, tenant binding
│   ├── keys.py              # API key rotation and revocation
│   ├── metering.py          # usage roll ups and DLQ
│   ├── rate_limit.py        # tenant token bucket
│   ├── models.py            # free model catalog and tenant default
│   ├── models_registry.json # the zero cost catalog
│   └── tests/
├── java-services/
│   ├── gateway-java/        # Spring Cloud Gateway edge (port 8080)
│   └── mcp-server/          # Spring AI MCP server (port 8081)
├── portal-frontend/         # Angular portal (port 4200)
├── auth0/actions/           # Post Login and M2M Actions
├── config/                  # settings and guardrails
├── agent_engine/            # LangGraph orchestration
├── evals/                   # judge and regression hooks
├── observability/           # Splunk and Dynatrace exporters
├── splunk/                  # local Splunk configuration
├── tripwire/                # file integrity monitor
├── docker-compose.yml
└── docs/                    # specs, scope, runbooks, reviews
```

## Architecture overview

```mermaid
flowchart TD
    subgraph Client ["Client Layer"]
        UI["Angular Portal\n(Port 4200)"]
    end

    subgraph Auth ["Authentication & Identity"]
        Auth0["Auth0 OIDC Provider\n(JWKS RS256 / Authorize)"]
    end

    subgraph Edge ["Edge & Reverse Proxy"]
        Nginx["Nginx Reverse Proxy\n(portal-frontend container)"]
    end

    subgraph Gateways ["Dual Gateway Layer"]
        PyGW["FastAPI Gateway (Python)\n(Port 8000)"]
        JavaGW["Spring Cloud Gateway (Java 21)\n(Port 8080)"]
    end

    subgraph Security ["Security & Monitoring"]
        Tripwire["Tripwire FIM Container"]
    end

    subgraph Core ["Orchestration & State"]
        Redis[("Redis 7\nState and Rate Limits")]
        MCPServers["MCP Server\n(Spring AI)"]
    end

    subgraph Observability ["Telemetry & Governance"]
        Splunk["Splunk / HEC"]
    end

    UI -- "1. Login / Redirect" --> Auth0
    Auth0 -- "2. Return JWT Token" --> UI
    UI -- "3. Authenticated Requests" --> Nginx
    Nginx --> PyGW
    Nginx --> JavaGW
    PyGW -- "Verify Token (JWKS)" --> Auth0
    JavaGW -- "Verify Token (JWKS)" --> Auth0
    PyGW -- "Tenant State, Limits, Cache" --> Redis
    JavaGW --> Redis
    PyGW --> MCPServers
    PyGW -- "Audit and Telemetry" --> Splunk
    Tripwire -. "Inspect RO Volumes" .-> PyGW
```

## Authentication and onboarding

### How a session works

1. The portal redirects to Auth0 Universal Login with the API audience `https://api.agentshield.local`.
2. Auth0 returns an access token and an ID token. The access token is what the gateways verify.
3. The Post Login Action `auth0/actions/add-tenant-claims.js` stamps three namespaced claims on both tokens:
   - `https://api.agentshield.local/tenant_id`
   - `https://api.agentshield.local/permissions`
   - `https://api.agentshield.local/workspace_name`
4. The gateway verifies the JWT against Auth0 JWKS, reads the tenant claim, and scopes every read and write to that tenant.

Custom claims on an access token must be namespaced. Auth0 reserves the bare `permissions` name for its own RBAC, and a collision causes the custom claim to be silently dropped. That is why the Action and `gateway/auth.py` both use the full URI form.

A machine to machine token never sees a Post Login Action. The Action `auth0/actions/add-m2m-tenant-claims.js` runs on the Client Credentials Exchange trigger and stamps the same claims from `event.client.metadata`.

### Scopes

| Scope | Grants |
|---|---|
| `tools:execute` | Invoke a registered MCP tool |
| `logs:read` | Read the tenant telemetry feed |
| `keys:write` | Create, rotate, and revoke tenant API keys, limited to scopes the caller holds |
| `billing:admin` | Read cost fields and manage billing |
| `telemetry:admin` | Read platform health and redrive the telemetry dead letter queue |

The dev stand in token `dev-mock-token` holds `tools:execute`, `logs:read`, `keys:write`, and `telemetry:admin`. The stand in `dev-unprivileged-token` holds only `logs:read`.

### Onboarding

Self serve signup is the default path:

1. Open `/` and choose **Create account**. Auth0 Universal Login handles signup; the database connection must allow it.
2. The Post Login Action derives `tenant_` plus 16 hex characters from the Auth0 `sub`, stamps a workspace name from the email local part, and gives a new user `tools:execute`, `logs:read`, and `keys:write`.
3. The first authenticated gateway call creates `tenant:{id}:config` with one atomic script: plan `free`, 20 requests per minute, and a 0 dollar paid budget. Free models work immediately; paid models return 402.
4. An unverified address is refused at login with `Verify your email to finish setting up your workspace.`, and no tenant is created.

Operators can still pin a tenant by setting `app_metadata.tenant_id` and `app_metadata.permissions` in Auth0. Stored values win field by field, so an explicit empty permission list or an admin scope is honored. The development tenant `tenant_alpha` is seeded at startup with 60 requests per minute and a 50 dollar budget; the dev token resolves to it.

Signups are open to anyone who can verify an email. Invitations, multiple users per tenant, and paid upgrades are not part of this slice.

### Portal routes

| Route | Access | Purpose |
|---|---|---|
| `/` | Public | Landing with Sign in and Create account |
| `/pricing` | Public | Plans |
| `/dashboard` | Authenticated | Usage, quality, and service health |
| `/logs` | Authenticated | Tenant scoped audit stream |
| `/keys` | Authenticated | API key lifecycle |
| `/models` | Authenticated | Free model catalog and default model |
| `/agent`, `/evaluations` | Authenticated | Agent and evaluation surfaces |
| `/docs` | Public | API reference |

## Free model catalog

The catalog is `gateway/models_registry.json`. Every entry is priced at zero: six local Ollama models and four hosted free tier models.

The gateway exposes the catalog on internal portal routes, not on the six route public contract:

| Route | Method | Purpose |
|---|---|---|
| `/v1/models` | GET | List the free catalog |
| `/v1/models/default` | GET | Read the tenant default |
| `/v1/models/default` | POST | Pin the tenant to a catalog model |

The tenant default is stored in the `default_model` field of `tenant:{tenant_id}:config`. When unset, the first catalog entry is used.

The chat route accepts an optional `model`. When it is omitted, the tenant default is used. Catalog models cost 0. An explicit paid model is priced from `gateway/config/prices.json`. The chat route is still a mock: it resolves the model, applies guards, prices the request, meters it, and returns a stub completion.

## Local prerequisites

- Python 3.12+
- Java 21+
- Maven 3.9+
- Docker Desktop with Compose
- Redis (the compose stack provides one)
- Optional accounts for LangSmith, Splunk, Dynatrace, Stripe, and an OIDC provider

## Configuration

Copy the example configuration into the local environment file:

```bash
cp .env.example .env
```

Fill in only the services you intend to run. Never commit `.env` or real credentials. `DEV_MODE=true` enables the local stand in tokens and is refused unless `APP_ENV=development`.

Note that a Homebrew `redis-server` often holds `127.0.0.1:6379`. The compose gateway uses `redis://redis:6379`, so host side tooling can touch a different Redis than the containers. Drive Redis checks from inside the gateway container.

## Local startup

```bash
docker compose up -d --build
```

### Service endpoints

| Service | URL / Port | Description |
|---|---|---|
| Angular Portal | http://localhost:4200 | Main UI and control plane |
| FastAPI Gateway | http://localhost:8000 | Python edge gateway and API |
| Java Gateway | http://localhost:8080 | Spring Boot edge gateway |
| Java MCP Server | http://localhost:8081 | Model Context Protocol server |
| Splunk Web | http://localhost:8001 | Observability dashboards |
| Splunk HEC | http://localhost:8088 | HTTP Event Collector |
| Tripwire | N/A | File integrity monitoring |
| Redis | localhost:6379 | Cache, limits, keys, tenant state |

### Local development credentials

| Credential | Value | Principal |
|---|---|---|
| Bearer token | `dev-mock-token` | `tenant_alpha` with member and admin scopes |
| Bearer token | `dev-unprivileged-token` | `tenant_alpha` with `logs:read` only |
| API key | `key_alpha_123` | `tenant_alpha` |

Examples:

```bash
curl -H "Authorization: Bearer dev-mock-token" http://localhost:8000/v1/keys
curl -H "X-Tenant-API-Key: key_alpha_123" http://localhost:8000/v1/models
```

### Common operations

| Goal | Command |
|---|---|
| Start everything | `docker compose up -d` |
| Stop everything | `docker compose down` |
| Rebuild and start | `docker compose up -d --build` |
| Rebuild only the portal | `docker compose up -d --build portal-frontend` |
| Rebuild only the Python gateway | `docker compose up -d --build gateway-python` |
| View all logs | `docker compose logs -f` |
| Monitor Tripwire | `docker logs -f agent-shield-tripwire` |
| Check service status | `docker compose ps` |
| Enter the Python gateway | `docker exec -it agentshield-python-gateway sh` |

The portal and the Python gateway bake their code into the image. A running container can be many changes behind until you rebuild it. Hard refresh the browser after a portal rebuild, because the old JavaScript chunk stays cached.

## Deploy to OpenShift

Manifests live in `deploy/kubernetes/`. They use Kustomize overlays for dev and prod.

```bash
oc login --token=<TOKEN> --server=https://api.rm2.thpm.p1.openshiftapps.com:6443
oc new-project agentshield 2>/dev/null || oc project agentshield
oc apply -k deploy/kubernetes/overlays/prod
```

Or run the full build and deploy:

```bash
./deploy/kubernetes/deploy.sh
```

See `docs/runbooks/openshift-deployment.md` for commands, autoscaling, AppDynamics setup, and troubleshooting. Microservices patterns are documented in `docs/architecture/microservices-patterns.md`.

## Testing

Backend:

```bash
REDIS_URL=redis://localhost:6379/0 .venv/bin/python -m pytest gateway/tests -q
```

The suite is hermetic against fakeredis. The `REDIS_URL` override is only needed when the host `.env` points at `redis://redis:6379`. Install `requirements-dev.txt` so `fakeredis[lua]` is present, or the metering tests fail.

Portal:

```bash
cd portal-frontend
npx ng test --watch=false --browsers=ChromeHeadless
npx ng build
```

Auth0 Action logic:

```bash
node --test auth0/actions/add-tenant-claims.test.js
```

Current state: 435 backend, 194 portal, and 14 Action tests pass.

## API contract

The public machine contract is six paths, documented at `/docs`:

| Path | Method | Scope |
|---|---|---|
| `/v1/chat/completions` | POST | Tenant quota gate |
| `/v1/tools/execute` | POST | `tools:execute` |
| `/v1/usage/summary` | GET | Tenant scoped; cost fields need `billing:admin` |
| `/v1/keys` | GET | Tenant scoped |
| `/v1/keys` | POST, DELETE | `keys:write` |
| `/v1/keys/{key_id}/rotate` | POST | `keys:write` |
| `/metrics` | GET | Internal only (cluster scrape, no auth, no tenant data) |

Operational routes (health, telemetry ingest, billing webhook, the `/api` portal aliases, and `/metrics` for Prometheus scraping) are excluded from the public OpenAPI schema.

A Bearer token takes precedence over an API key when both are present. Key writes require `keys:write` and can only grant scopes the caller already holds.

## Security baseline

- Use OIDC/OAuth2 for human login and short lived JWTs.
- Store service credentials in a secret manager in deployed environments.
- Hash tenant API keys. Do not store them in plaintext.
- Apply tenant scoping at every data and tool boundary.
- Validate MCP tool arguments with typed schemas and enforce per tool permissions.
- Redact prompts, responses, tokens, and credentials before exporting telemetry.
- Add request IDs, audit events, budget checks, and idempotency handling to gateway requests.
- Treat model output as untrusted input.

## Roadmap

- Real model execution behind the existing chat contract
- Real Stripe billing and metered usage reporting
- Invitations and multiple users per tenant
- Evaluation judge for answer quality
- Prompt tester for guardrails
- Tenant administration and support workflows

## Development principles

- Prefer reproducible local infrastructure through Docker Compose.
- Keep provider specific code behind interfaces so routing and fallback stay testable.
- Test security failures, budget exhaustion, rate limit behavior, fallback behavior, and tenant isolation before optimizing throughput.
- Use synthetic or scrubbed data for load tests and evaluation datasets.

## License

License selection is pending.

## OpenShift Login Locally
Log in as administrator:
  Username: kubeadmin
  Password: rIRa4-wXb9d-yD9Sd-PGh9b

Log in as user:
  Username: developer
  Password: developer
