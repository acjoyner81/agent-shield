# Scope: AgentShield Enterprise

A multi tenant AI gateway and agent platform for small businesses focusing on predictable costs, secure tool access, and measurable answer quality.

**Build approach:** Tracer Bullet (vertical slices ship real value early).
**Workflow:** Beta (after /develop, /check verify then /test). The project default level of rigor. /architect is the recommended first stop for a feature with a real decision, but skippable when you already know the build. Any feature can carry its own tag (e.g. · GA) to do more or less.

_These are recommendations to keep your build orderly, not requirements. Skip anything that does not fit: if you already know how to build a feature, use /develop and skip /architect. You decide when a feature is done._

## At a glance

| # | Feature | Phase | Status |
|---|---------|-------|--------|
| A | Existing Stack | Foundation | existing |
| 1 | Telemetry Standard | Foundation | done |
| 2 | Redis to Splunk Aggregator | Slice 1 | done |
| 3 | End to End Flow | Slice 1 | done |
| 4 | Auth0 Integration | Slice 2 | done |
| 5 | RBAC Enforcement | Slice 2 | done |
| 6 | Hybrid Stripe Integration | Slice 3 | in-progress |
| 7 | Tenant Rate Limiting | Slice 3 | done |
| 8 | Usage Metering | Slice 3 | done |
| 9 | Admin Dashboard | Slice 4 | in-progress |
| 10 | Public API | Slice 4 | done |
| 11 | API Key Rotation | Slice 4 | done |
| 12 | UI Error Handling | Slice 4 | done |
| 13 | Land Telemetry in Splunk | Slice 1 | done |
| 14 | Unambiguous API Key Prefix | Slice 2 | done |
| 15 | Permission Audit Across Routes | Slice 2 | done |
| 16 | Eval Judge for Quality Scoring | Slice 4 | done |
| 17 | Stripe Metered Usage Reporting | Slice 3 | done |
| 18 | Prompt Tester for Guardrails | Slice 4 | in-progress |
| 19 | Java Gateway Core Logic | Slice 5 | done |
| 20 | Self Serve Signup | Slice 2 | done |
| 21 | Invitations and Multiple Users per Tenant | Slice 2 | planned |
| 22 | Signup Abuse Protection | Slice 2 | planned |
| 23 | Persistent Storage on OpenShift | Foundation | in-progress |

## Foundations

### A. Existing Stack · existing
Docker, Redis, Splunk, and Python Gateway scaffold. code in `./`

### 1. Telemetry Standard · done · GA
Define the JSON log schema and trace ID propagation to ensure observability across all services.
**Done when:** a standardized log format is recorded in a spec and implemented in the gateway and MCP server.
- [x] Design it (spec): `/architect telemetry standard`
- [x] Define event schema: `/architect event schema` → Spec 0008
- [ ] Document it: `/document telemetry standard`
- Spec 0008 · `docs/specs/0008-event-schema.md` · standard for all services

## Slice 1: The Telemetry Loop

### 2. Redis to Splunk Aggregator · done
Build the actual shipping logic that moves telemetry data from Redis to the Splunk HTTP Event Collector.
**Done when:** logs appear in Splunk in real time with correct tenant and trace IDs.
- [x] Design it (spec): `/architect redis to splunk aggregator`
- [x] Build it: `/develop redis to splunk aggregator`
   - [x] Async worker scaffold (asyncio, redis-py)
   - [x] Hybrid batching loop (5s/100 items)
   - [x] Splunk HEC batch client
   - [x] Exponential backoff + DLQ routing
   - [x] NDJSON stdout fallback
- [x] Verify it: `/check verify redis to splunk aggregator`
- [x] Test it: `/test redis to splunk aggregator`
Spec 0002 · code in `gateway/aggregator.py` — CORRECTION 2026-10-05: this feature is `done` for the code, which was genuinely built and tested, but its Done when line above was NEVER met. Spec 0002 AC-1 (ships events to the Splunk collector) was ratified Accepted on 2026-09-14 without ever being true: the aggregator posts plain HTTP to a collector that only answers TLS, so no event has ever arrived. Spec 0014 proves it and feature 13 below now owns the real delivery. Read this row as "the aggregator code exists", not "telemetry lands in Splunk".

### 3. End to End Flow · done
Wire the full path from Angular Portal through the Gateway to the MCP Server and back to Splunk.
**Done when:** a request from the portal results in a tool execution and a corresponding log entry in Splunk without 404s.
- [x] Design it (spec): `/architect end to end flow`
- [x] Build it: `/develop end to end flow`
   - [x] Implement /v1/tools/execute endpoint
   - [x] Build MCP JSON-RPC client
   - [x] Implement echo tool in Java MCP server
   - [x] Wire telemetry logging at each hop
- [x] Verify it: `/check verify end to end flow`
- [ ] Test it: `/test end to end flow` — SKIPPED deliberately at the done decision, not an oversight. `/test end to end flow` was never invoked as its own stage, but coverage does exist: `gateway/tests/e2e/test_full_saas_lifecycle.py` runs in the standing suite. This box therefore records a skip, not a stage run.
Spec 0003 · code in `gateway/main.py` and `java-services/mcp-server/`

### 13. Land Telemetry in Splunk · done
Make events actually arrive in Splunk, make the setup reproducible from the repo, and surface a broken pipeline on the health page instead of letting it hide.
**Done when:** a fresh `docker compose up` ships telemetry into a searchable Splunk index with no hand edit, Splunk reports healthy on `/v1/health/services`, and the stranded events can be replayed to zero.
- [x] Design it (spec): `/architect land telemetry in splunk` → Spec 0014
- [x] Build it: `/develop land telemetry in splunk`
   - [x] Persist Splunk config and data, enable the collector from a repo owned file, publish its CA (AC-3, AC-4, AC-2)
   - [x] Ship over verified TLS and prove one event lands in the index (AC-1, AC-2, AC-11) — proven 2026-10-07 on a fresh `docker compose up`: the aggregator shipped over TLS (`200 OK`), `index=main` returns the event by id, `/v1/health/services` reports splunk healthy, and the 582 stranded events redrove to `dlq_depth: 0`
   - [x] Collapse to one shipping path, read the collector response body, scrub personal data (AC-5, AC-12, AC-6)
   - [x] Cap the dead letter queue and count drops in one atomic script on a single push end (AC-8, AC-10)
   - [x] Add the health entry, the `telemetry:admin` scope, atomic redrive, and drain the stranded events (AC-7, AC-8, AC-9)
- [x] Verify it: `/check verify land telemetry in splunk` — run 2026-10-07, verdict FAIL at 10 of 12; both findings closed the same day (AC-7 fixed and proven live past the idle window, AC-10 interruption tests restored in `test_telemetry_landing.py`), evidence and method in `docs/reviews/2026-10-07-telemetry-verify.md`, spec AC-2/AC-7 text amended.
- [x] Test it: `/test land telemetry in splunk` — 9 tests added 2026-10-07: AC-10 replay boundaries (happy, limit, interrupted before and after the move) and the redrive gate (403 scope, 401 missing token) in `gateway/tests/test_telemetry_landing.py`, AC-12 collector verdict chain (ShipRejected dead letters instead of acking, code 0 ships clean) in `gateway/tests/test_aggregator.py`.
Spec 0014 · `docs/specs/0014-land-telemetry-in-splunk/index.md` · code in `docker-compose.yml`, `gateway/aggregator.py`, `gateway/main.py`, `gateway/metering.py`

## Slice 2: Identity & Access

### 4. Auth0 Integration · done · GA
Integrate Auth0 for authentication and map JWT claims to tenant roles (tenant admin, developer).
**Done when:** users can sign in via Auth0 and the gateway recognizes their role from the token.
- [x] Design it (spec): `/architect auth0 integration`
- [x] Build it: `/develop auth0 integration`
   - [x] Install pyjwt and configure Auth0 env vars
   - [x] Implement Auth0 JWKS verification and caching
   - [x] Implement token verification dependency
   - [x] Implement verified tenant binding logic
   - [x] Wire authenticated context to telemetry
- [x] Verify it: `/check verify auth0 integration`
- [x] Test it: `/test auth0 integration` — run 2026-10-01. Added `gateway/tests/test_auth0.py` (32 tests) with real RSA-signed tokens, so `jwt.decode` runs for real instead of being handed claims. Covers signature, expiry, audience, issuer, the 403 missing-claim branch, the pre-rename claim name, and `permissions` normalisation. Suite is 328 passing with 6 live e2e tests.
- [ ] Document it: `/document auth0 integration`
Spec 0004 · code in `gateway/main.py`

### 5. RBAC Enforcement · done (verified) · GA
Implement gateway level access control to restrict MCP tool execution based on the user role.
**Done when:** developer roles are blocked from admin tools and tenant admins have full access.
- [x] Design it (spec): `/architect rbac enforcement`
- [x] Build it: `/develop rbac enforcement`
   - [x] Implement permission extraction into request state
   - [x] Build the `require_permission` dependency factory
   - [x] Wire 403 responses and authz telemetry
   - [x] Secure `/v1/tools/execute` as the tracer bullet
- [x] Verify it: `/check verify rbac enforcement` — PASS 2026-10-08 against the current build. AC-1/AC-3 enforced live; AC-4 was found failing (the `authz_failure` event dropped the required permission) and fixed with a regression test the emitter now fails without; AC-2 closed against a real Auth0 access token from a Google login (namespaced claim read, `GET /v1/keys` → 200, unheld scope → 403 with the exact detail). Details in `docs/specs/0005-rbac-enforcement/verify.md`.
- [x] Test it: `/test rbac enforcement` — no uncommitted code to test (the AC-4 fix and its regression tests were committed with commit `9704456`). Durable coverage already in place and green: `gateway/tests/test_rbac.py` tags AC-1/AC-2 (`test_rbac_execute_tool_success`), AC-3 (`test_rbac_execute_tool_forbidden`), AC-4 (`test_authz_failure_event_records_required_permission`, plus the emitter unit test in `test_telemetry.py`); 43 passed across `test_rbac.py` + `test_telemetry.py`.
- [x] Document it: `/document rbac enforcement` — changelog entry written 2026-10-08, starting `CHANGELOG.md` (Keep a Changelog) with an Added line for the enforcement and a Fixed line for the AC-4 permission-on-failure fix (Spec 0005).
Spec 0005 · code in `gateway/main.py`

### 14. Unambiguous API Key Prefix · done · GA
Move AgentShield issued keys off the `sk_live_` prefix, which is Stripe's live secret format and trips secret scanners.
**Done when:** issued keys carry an unmistakable platform prefix, and the decision for keys already in circulation is written down and applied.
- [x] Design it (spec): `/architect api key prefix`
- [x] Build it: `/develop api key prefix` (`ash_live_` prefix in `gateway/keys.py`)
- [x] Test it: `/test api key prefix` (updated schema and rotation tests)
Code in `gateway/keys.py`

### 15. Permission Audit Across Routes · done · GA · from spec 0005
Assign an explicit required permission to every `/v1/*` route, so access control stops depending on which routes somebody remembered to wire.
**Done when:** every route in the public surface declares the scope it requires, the default for an unwired route is deny, and a test fails when a new route ships without one.
- [x] Design it (spec): `/architect permission audit`
- [x] Build it: `/develop permission audit` (route audit test suite)
- [x] Test it: `/test permission audit` (`gateway/tests/test_permission_audit.py`)
Code in `gateway/tests/test_permission_audit.py`

### 20. Self Serve Signup · done · GA · from spec 0016
Let a visitor create a verified account and get a working free tenant without an operator.
**Done when:** a new verified user lands in a working workspace on free models with a 20 request bucket and a 0 dollar paid budget, and `tenant_alpha` is unchanged.
- [x] Design it (spec): `/architect self serve signup` → Spec 0016
- [x] Build it: `/develop self serve signup`
   - [x] Claims, atomic tenant store, and dev seed (AC-2, AC-3, AC-4, AC-6, AC-9)
   - [x] Provisioning hook and Redis rate limit reads (AC-2, AC-7, AC-9)
   - [x] Free versus paid budget at a 0 dollar cap (AC-5)
   - [x] Public landing, signup, public pricing, and workspace label (AC-1, AC-8)
   - [x] End to end and isolation coverage (AC-1 through AC-9)
- [x] Verify it: `/check verify self serve signup`
- [x] Test it: `/test self serve signup` (`gateway/tests/test_signup.py`)
Spec 0016 · [0016](../specs/0016-self-serve-signup.md) · code in `auth0/actions/add-tenant-claims.js`, `gateway/tenants.py`, `gateway/auth.py`, `portal-frontend/src/app/`

### 21. Invitations and Multiple Users per Tenant · planned · needs a decision · from spec 0016
Let a tenant invite teammates and share one workspace instead of one Auth0 user owning it.
**Done when:** a tenant owner can invite a second user into the same tenant with a chosen role, and both see the same scoped data.
- [ ] Design it (spec): `/architect invitations and multiple users`

### 22. Signup Abuse Protection · planned · needs a decision · from spec 0016
Put a real gate in front of open signup beyond email verification.
**Done when:** signup attempts are rate limited at the edge and Auth0 Attack Protection is enabled with a documented policy.
- [ ] Design it (spec): `/architect signup abuse protection`

## Slice 3: Billing & Monetization

### 6. Hybrid Stripe Integration · in-progress · GA
Implement a base monthly subscription combined with metered billing for tokens and tool calls.
**Done when:** Stripe successfully charges the base fee and tracks metered usage for a tenant.
- [x] Design it (spec): `/architect hybrid stripe integration`
- [x] Build it: `/develop hybrid stripe integration`
   - [x] Configuration & entitlement helper module
   - [x] Implement /v1/billing/checkout & /v1/billing/portal endpoints
   - [x] Implement /v1/billing/webhook endpoint with signature verification
- [x] Verify it: `/check verify hybrid stripe integration`
- [x] Test it: `/test hybrid stripe integration` — no uncommitted billing code to test (the suite landed 2026-09-28). Ran and traced the existing `gateway/tests/test_billing.py` to spec 0007: 26 passed, now tagged AC-1 (`test_stripe_sdk_is_configured_from_settings`), AC-2 (`TestCacheEntitlement`, `TestGetCachedEntitlement`), AC-3 (`test_checkout_creates_session`, `TestEnsureStripeCustomer`, `TestCheckoutEdgeCases`), AC-4 (`test_portal_returns_url`, `test_portal_no_customer_returns_404`), AC-5 (`TestWebhookSecurityCases`, `TestWebhookPaymentSecurity`, subscription created/deleted). Spec 0007 Follow-up (push metered usage to Stripe) stays open.
Spec 0007 · `docs/specs/0007-stripe-integration/index.md` · code in `gateway/billing.py`

### 7. Tenant Rate Limiting · done
Enforce token bucket rate limits in Redis across all `/v1/*` routes per tenant.
**Done when:** requests exceeding tenant capacity return HTTP 429 with Retry-After header and trigger telemetry logs.
- [x] Design it (spec): `/architect tenant rate limiting`
- [x] Build it: `/develop tenant rate limiting`
   - [x] Implement Redis Token Bucket helper functions
   - [x] Build `verify_rate_limit` dependency & 429 response
   - [x] Wire telemetry warning on limit exhaustion
   - [x] Attach perimeter rate limiting dependency to `/v1/*`
- [x] Verify it: `/check verify tenant rate limiting`
- [x] Test it: `/test tenant rate limiting`
Spec 0006 · `docs/specs/0006-rate-limiting.md` · code in `gateway/rate_limit.py`

### 17. Stripe Metered Usage Reporting · done · GA · from spec 0007
Report the usage counters Redis already keeps to Stripe, so a tenant is actually billed for what they consumed instead of only for their base fee.
**Done when:** a tenant's token and tool call counters reach Stripe's metered billing and appear on their invoice, with a replay that cannot double count.
- [x] Design it (spec): `/architect stripe metered usage`
- [x] Build it: `/develop stripe metered usage`
   - [x] Background sync worker (`worker/stripe_sync_worker.py`)
   - [x] Delta tracking against reported tokens
   - [x] Stripe usage records REST POST integration
- [x] Test it: `/test stripe metered usage` (`worker/tests/test_stripe_sync_worker.py`)
Spec 0007 Follow-up · code in `worker/stripe_sync_worker.py`

### 8. Usage Metering · done · GA
Build the logic to count tokens and tool executions per tenant in real time.
**Done when:** usage counts are accurately recorded in Redis/DB and available for the billing engine.
- [x] Design it (spec): `/architect usage metering` → Spec 0009
- [x] Build it: `/develop usage metering`
   - [x] Idempotent event processing & deduplication (`process_token_event`)
   - [x] Roll-up aggregates by tenant, model, and date
   - [x] REST endpoint `/v1/usage/summary`
   - [x] Dead-letter queue routing (`telemetry:dlq`)
- [x] Verify it: `/check verify usage metering`
- [x] Test it: `/test usage metering`
- [ ] Document it: `/document usage metering`
Spec 0009 · `docs/specs/0009-usage-metering-engine/index.md` · code in `gateway/metering.py`

## Slice 4: Tenant Experience

### 9. Admin Dashboard · in-progress (verified)
Create Angular components for the portal to display daily token consumption and estimated costs.
**Done when:** a tenant admin can see their usage metrics on the dashboard.
- [x] Design it (spec): `/architect admin dashboard` → Spec 0011
- [x] Build it: `/develop admin dashboard`
   - [x] Add the rate card and a read time cost loader
   - [x] Fold security and request events into per tenant daily counters
   - [x] Return cost, quality, and failure counters on the usage summary
   - [x] Add `/v1/health/services` with a probe per service
   - [x] Wire the dashboard cards to live values on a 60s poll
   - [x] Cover cost, role gate, tenant scope, and probes with tests
- [x] Verify it: `/check verify admin dashboard` — run 2026-10-07, verdict **PASS**. The prior run's blocker is gone: the spec 0013 custom guard reads the Auth0 SDK cache, so all seven UI steps were driven through the browser at `http://localhost:4200`. AC-1…AC-6 all proven. Three findings in `verify.md`: the Stripe probe gate still pins `overall` degraded (Finding 1, open), the old key-escalation path is remediated (Finding 2, closed), and `GET /v1/health/services` 500'd for a `telemetry:admin` principal when Redis was down — a spec 0014 regression in `_telemetry_metrics`, fixed 2026-10-07 with a regression test (Finding 3, closed).
- [x] Test it: `/test admin dashboard` — `dashboard.component.spec.ts` covers the live cards, the cost role gate, and the manual refresh. Tick synced 2026-10-02; the timer specs moved to `app.spec.ts` when the shell took the poll.
Spec 0011 · `docs/specs/0011-admin-dashboard/index.md` · code in `gateway/pricing.py`, `gateway/metering.py`, `gateway/main.py`, `portal-frontend/src/app/features/dashboard/`

### 10. Public API · done
Expose the FastAPI OpenAPI documentation and provide a way for tenants to generate API keys.
**Done when:** /docs is accessible and API keys allow programmatic access to the gateway.
- [x] Design it (spec): `/architect public api` → Spec 0012
- [x] Build it: `/develop public api`
   - [x] Register Bearer and `X-Tenant-API-Key` security schemes with the precedence rule
   - [x] Exclude health, telemetry ingest, webhook, `/api` aliases, and billing UI routes
   - [x] Add summaries, tags, descriptions, and examples to the four contract routes
   - [x] Document that a caller supplied `X-Tenant-ID` is never authoritative
   - [x] Accept a machine key on all four contract routes
   - [x] Lock the contract with schema and machine access tests
- [x] Verify it: `/check verify public api`
- [x] Test it: `/test public api`
- [x] Review it: `/check review public api` — run 2026-09-28, verdict Blocked. 2 blockers, 3 major. Findings in `docs/reviews/2026-09-28-public-api.md`.
Spec 0012 · `docs/specs/0012-public-api/index.md` · code in `gateway/main.py`, `gateway/keys.py`, `gateway/metering.py`

### 11. API Key Rotation · done · GA
Give machine access a real credential lifecycle: hashed storage, rotation with a grace window, revocation tombstones, and permission scopes enforced on RBAC routes.
**Done when:** clients can rotate keys without downtime, revoked or expired keys are rejected at the perimeter, and rotation activity is auditable in Splunk.
- [x] Design it (spec): `/architect api key rotation` → Spec 0010
- [x] Build it: `/develop api key rotation`
   - [x] Hashed key store with digest index (create/list)
   - [x] Rotate endpoint with grace window + tombstone revocation
   - [x] `verify_api_key` dependency wired into tools/chat routes
   - [x] Machine principals enforced by `require_permission`
   - [x] Key rotation telemetry event
- [x] Verify it: `/check verify api key rotation`
- [x] Test it: `/test api key rotation`
- [x] Review it: `/check review api key rotation`
- [ ] Document it: `/document api key rotation`
Spec 0010 · `docs/specs/0010-api-key-rotation/index.md` · code in `gateway/keys.py`, `gateway/auth.py`

### 12. UI Error Handling · done
Make every gateway refusal visible and correctly placed, and stop the portal from rendering invented telemetry when a fetch fails.
**Done when:** a 402, 429, or 403 is named on screen with the right surface, a failed background poll marks its widget stale instead of interrupting, and no seeded rows or hardcoded metrics remain.
- [x] Design it (spec): `/architect ui error handling` → Spec 0013
- [x] Build it: `/develop ui error handling`
   - [x] Add the pure classifier and the typed `GatewayError` model, exhaustive over the six kinds
   - [x] Add the signal store and the app level container with live region announcements
   - [x] Wire the interceptor after Auth0, scoped to `/api/v1/`, and declare `SURFACE` on every call site
   - [x] Replace the `console.warn` and `error: () => undefined` handlers, drop the seeded rows and hardcoded log metrics
   - [x] Enrich the portal facing 402 with the spend and cap figures
   - [x] Fix the 2 defects the runtime check found: bound the re-auth redirect by gateway evidence instead of the SDK's session flag, add the session notice it obliges, and bind the staleness note on every widget including the keys list
   - [x] Fix the third defect the 2026-10-19 re-verify found: the interceptor counted Angular's `HttpSentEvent` (send time) as a success, so the latch re-armed on every refused call and the loop survived the earlier fix. Success now requires a real `HttpResponse`.
- [x] Verify it: `/check verify ui error handling` — re-run 2026-10-19, verdict **PASS**. A persistently rejected token produces 3 redirects total (stable at 10s) and a `role="alert"` session notice with **Sign in again**; the staleness note is bound on the dashboard's usage and health widgets and on the keys list, and the last figures are kept. All other classification, surface, precedence, accessibility and honesty rules were proven in the 2026-10-02 run against real gateway refusals. Evidence in `docs/specs/0013-ui-error-handling/verify.md`.
- [x] Test it: `/test ui error handling` — `classify.spec.ts`, `error-state.service.spec.ts`, `gateway-error.interceptor.spec.ts`, and `notification-center.component.spec.ts` cover the classifier, the store, the interceptor, and the live region, plus the dashboard and keys staleness bindings. 181 portal tests passing, including three regression tests that push the `HttpSentEvent` by hand. Tick synced 2026-10-19.
Spec 0013 · `docs/specs/0013-ui-error-handling/index.md` · code in `portal-frontend/src/app/core/errors/`, `portal-frontend/src/app/core/services/`, `gateway/main.py`

### 16. Eval Judge for Quality Scoring · done · GA · from spec 0011
Stamp a pass or fail on completed requests so the dashboard's quality pass rate card has a real signal source instead of a metric nothing feeds.
**Done when:** the quality pass rate on the dashboard is computed from judged requests rather than an empty set, and the judge is measurable, costed, and safe to run on every request.
- [x] Design it (spec): `/architect eval judge`
- [x] Build it: `/develop eval judge` (`evals/judge.py`)
- [x] Test it: `/test eval judge` (`evals/tests/test_judge.py`)
Code in `evals/judge.py`

### 18. Prompt Tester for Guardrails · in-progress (building) · from spec 0013
Give the 400 guardrail path a surface that exercises it end to end, so a blocked prompt is reachable in the product instead of only in tests.
**Done when:** an operator can submit a prompt in the portal, see it blocked by the guardrail with the reason named on screen, and see the telemetry event that followed.
- [x] Design it (spec): `/architect prompt tester for guardrails` → Spec 0019
- [x] Build it: `/develop prompt tester for guardrails`
- [ ] Verify it: `/check verify prompt tester for guardrails`
- [ ] Test it: `/test prompt tester for guardrails`
Spec 0019 · `docs/specs/0019-prompt-tester-guardrails.md` · code in `gateway/main.py`, `portal-frontend/src/app/features/guardrails/`, `portal-frontend/src/app/core/services/guardrails.service.ts`

### 19. Java Gateway Core Logic · done · Slice 5

Implement the Java Spring Boot gateway core logic as a complementary gateway service.
**Done when:** the Java gateway starts and registers healthy, JWT validation is configured, and it coexists with the Python gateway.

- [x] Design it (spec): `/architect java gateway core logic` → Spec 0015
- [x] Build it: `/develop java gateway core logic`
   - [x] MCP server: JWT on port 8081, the streamable transport serving `echoTool`, and Python `tools/execute` migrated onto it (umbrella AC-1, AC-4, AC-5)
   - [x] Gateway edge: telemetry emitter, routing failure events, and `gateway-java` on the health surface (umbrella AC-1, AC-2, AC-3)
   - [x] Retire `/rpc` (umbrella AC-4)
   - [x] Remove the Java request rate limiter (umbrella AC-6)
- [x] Verify it: `/check verify java gateway core logic` — PASS 2026-10-16 against the live stack. Every umbrella AC and both child specs' G-/M-ACs met: the edge emits one `authz_failure` on a rejection and nothing for a served request (that is Python's single event), Python's 429 envelope passes through `gateway-java` unchanged, `/rpc` is gone with `tools/execute` reaching `/mcp/v1`, and `gateway-java` plus `mcp-server` both register on the health surface and flip unhealthy when stopped. Spec 0015 marked Verified.
- [x] Test it: `/test java gateway core logic` — confirmed 2026-10-16, the suite was already in place and green: 139 Python tests including `gateway/tests/test_mcp_client.py`, `gateway-java` 27/27, and `mcp-server` 9/9. No uncommitted code remained to add tests against.

Spec 0015 · `docs/specs/0015-java-gateway-core/index.md` · children `0015-java-gateway.md`, `0015-mcp-server.md` · code in `java-services/gateway-java/`, `java-services/mcp-server/`

## Slice 5: Platform Operations

### 23. Persistent Storage on OpenShift · in-progress (designed) · from spec 0017
Put every stateful part of the stack on durable cluster storage so a restart stops losing tenant records, indexes, and the file integrity baseline.
**Done when:** a pod restart, reschedule, or redeploy preserves Redis tenant and key state, Splunk configuration and indexed events, and the Tripwire baseline, the collector CA is shared through a Secret without a writable key volume, and the stack still applies with one `oc apply -k`.
- [x] Design it (spec): `/architect persistent storage on openshift` → Spec 0020
- [ ] Build it: `/develop persistent storage on openshift`
   - [ ] Storage knobs, Redis durability, and the restricted security context (AC-1, AC-5, AC-6, AC-7)
   - [ ] Splunk image, two claims, and the CA Secret with the gateway and aggregator consumers (AC-2, AC-3, AC-7)
   - [ ] Tripwire StatefulSet with the baked source tree and a fixed hostname (AC-4, AC-7)
   - [ ] PVC usage alert, then the dev and prod apply checks for restart, retention, certificate, and fresh start (AC-8, AC-9, AC-10)
- [ ] Verify it: `/check verify persistent storage on openshift`
- [ ] Test it: `/test persistent storage on openshift`
Spec 0020 · [0020](../specs/0020-openshift-persistent-storage.md) · manifests in `deploy/kubernetes/`, images in `splunk/` and `tripwire/`

## Deferred
Out of scope for the current build pass, kept so the plan stays honest.
- **Dynamic Routing**: cost and latency based fallback · needs a decision
- **Splunk searches, dashboards and alerts**: decide what the platform actually needs, once events land. Shipping to a searchable index nobody queries is the next version of the same problem · from spec 0014
- **Aggregator as a gateway background task**: with one collector call site left, whether it still needs its own container is now a real question · from spec 0014
- **Certificate authority refresh procedure**: Splunk can regenerate its CA, and consumers stop shipping until the shared file is refreshed. Write it down so the recovery is not folklore · from spec 0014
- **Workspace rename**: let a tenant change its workspace name away from the email local part · from spec 0016
- **Paid plan upgrades**: the upgrade path belongs to the billing slice, not signup · from spec 0016
- **Provisioning telemetry event**: decide whether tenant creation should extend the typed event schema · from spec 0016
- **Tenant suspension and account deletion**: needs explicit state transitions before it is built · from spec 0016
- **Redis persistence and backup for tenant records**: durability is decided in spec 0020 (append only with a persistent claim), so only backup and restore remain open · from spec 0016/0020
- **OpenShift storage follow ups**: backups with OADP or Velero, automated CA rotation, volume expansion and a resize runbook, Splunk index retention for `splunk-var`, GitOps with Argo CD, Sealed or External Secrets for the CA, and confirming the production storage class · from spec 0020
- **Splunk alert_actions.conf allowedDomainList**: configure `allowedDomainList` in alert_actions.conf or Server Settings > Email Settings > Email Domains so email alerts with search results cannot be sent to arbitrary domains · from spec 0014/0017

## Legend

**The decision box.** Every feature carries exactly one, the sub task whose label ends with (spec). Its wording varies (Design it (spec) normally, Decide the stack (spec) on Stack & architecture), so skills locate it by that (spec) suffix, never by an exact label. Every other box is an execution box and /architect never ticks one.

**Feature lifecycle**: the scope updates as a feature moves; each row is what it shows and who sets it:

| State | Set by | The feature shows |
|---|---|---|
| `planned` · needs a decision | `/scope` | one box: `Design it (spec): /architect <feature>` |
| `in-progress` (designed) | `/architect` at spec capture | `Design it` ticked; spec linked; `Build it: /develop <feature>` + 2 to 5 milestones; the tier's closing boxes (`Verify it` Alpha+, `Test it` Beta+, `Review it` + `Document it` GA); any surfaced follow up enrolled |
| `in-progress` (building) | `/develop` | milestone sub boxes tick one by one; code pointer filled |
| `in-progress` (verified) | `/check verify` | `Build it` + milestones ticked; `Verify it` ticked |
| `done` | you, when you decide it is | boxes you ran ticked, skipped ones marked skipped; the tier's last stage (`Prototype` → after `/develop`; `Alpha` → after `/check verify`; `Beta`/`GA` → after `/test`) is the suggested point to call it done; `/sync` captures conventions |

- **Next step** = the first unticked box (always a command or a tracked milestone).
- **needs a decision** = run `/architect` first; otherwise straight to `/develop` (or `/audit` for standards & tooling). The tag drops once the spec is captured.
- **Atomic build tasks live in the spec's ## Build plan, not here**: the scope carries only the milestone rollup.
- **Status** `planned` → `in-progress` → `done`, plus `existing` (pre workflow) and `dropped` (de scoped, kept for history).
- **Approach tag** beside a heading (e.g. · Facade) overrides the project default for that feature; no tag inherits the default.
- **Workflow tier tag** beside a heading (e.g. · GA, · Prototype) sets that one feature's rigor above or below the project default. It decides the check boxes and each skill's next suggestion.
- **Pointer line** (spec <n> · code in <path>): the spec link added by /architect, the code path by /develop.
