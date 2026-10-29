# 0016. Self serve signup with automatic tenant provisioning

**Date**: 2026-10-26
**Status**: Accepted; built 2026-10-29, pending verification

## Summary

Today a person can sign in but cannot sign up. The only tenant is seeded in code, and the Auth0 login Action refuses any user without a tenant claim, so onboarding is manual. This decision adds a public signup path through Auth0, derives a stable tenant for each verified user, and lets the gateway create that tenant in Redis on the first authenticated call. New tenants start on free models with a 20 request per minute bucket and no paid spend.

## Context

AgentShield is a multi tenant gateway. Every request is scoped by a tenant claim, and every control (rate limit, budget, usage, keys, telemetry) is keyed by that tenant. The claim comes from an Auth0 Post Login Action that reads `app_metadata.tenant_id`. When the claim is missing the Action throws, because a token without a tenant cannot work. That was the right choice for a closed system, but it means the product has no way to accept a new customer without an operator editing Auth0 by hand and adding code config.

The current tenant registry is a static dictionary in `gateway/main.py` with one entry, `tenant_alpha`, and a matching API key used for local development. The portal has a real Auth0 session and PKCE callback, but its root URL redirects straight to a guarded dashboard, so a visitor never sees a signup choice. The free model catalog added in the previous slice makes a zero cost tier practical, which is what makes open signup worth building now rather than after billing.

The forces are: keep tenant isolation absolute; keep onboarding hands off; keep the local development tenant working unchanged; do not add a new service or database for a small record; and keep fake accounts out of the free tier. Invitations, teams, paid upgrades, and account deletion are outside this decision.

## Requirements

**User stories**:

- As a visitor, I want to create an account and land in a working workspace so that I can try the product without a sales call.
- As a new tenant, I want free models to work immediately so that I see value before entering payment details.
- As a platform operator, I want unverified new accounts refused and every tenant created exactly once so that the free tier is not a spam target and the registry stays truthful.
- As the local developer, I want `tenant_alpha` behavior unchanged so that existing tests and the dev token keep working.

**Acceptance criteria** (the contract, each criterion is IDed and independently checkable):

- **AC-1**: A visitor who is not signed in sees a public landing page at `/` with a working Sign in control and a working Create account control. Create account starts the Auth0 flow with `screen_hint=signup`. The pricing page is readable without signing in.
- **AC-2**: After a verified signup, the first authenticated API call creates exactly one tenant record in Redis with a `tenant_` identifier derived from the Auth0 user, a display name from the `workspace_name` claim (stamped from the email local part, else `My workspace`), plan `free`, rate limit 20 requests per minute, paid budget 0, the Auth0 user id as owner, and a creation timestamp. Later calls return the same record and never overwrite fields that already exist.
- **AC-3**: Tokens issued to every user carry the namespaced `workspace_name` claim. A user with no stored tenant receives a derived `tenant_id`, and a user with no stored permissions receives exactly `tools:execute`, `logs:read`, and `keys:write`, never `telemetry:admin`. Values already stored in `app_metadata` override the defaults and are never replaced. Precedence is field by field: a stored empty permissions array is honored as an explicit choice, and a stored admin scope is honored because an operator assigned it; only the default set is capped at the three member scopes.
- **AC-4**: A user whose email is not verified and who has no stored tenant is refused at login with the message `Verify your email to finish setting up your workspace.`, and no tenant record is created. A user who already has a stored tenant is not refused for verification.
- **AC-5**: A new tenant can complete a free model request at a 0 dollar budget, and a paid model request at that budget returns 402 with the budget details.
- **AC-6**: Two concurrent first requests from the same user produce one complete tenant record, never two records and never a partially initialized one.
- **AC-7**: A new tenant cannot read another tenant's data and cannot reach admin scoped routes. An unknown API key is rejected with 401 and does not create a tenant.
- **AC-8**: The sidebar shows the tenant's workspace name from the token, not a hardcoded label, for both new tenants and the seeded development tenant.
- **AC-9**: The development tenant `tenant_alpha` keeps its current behavior: the dev token works, its bucket stays 60 requests per minute, and its daily budget stays 50 dollars.

## Options considered

### Option 1: Auth0 signup with a derived tenant and lazy gateway provisioning

Signup runs on Auth0 Universal Login. The Post Login Action derives a stable tenant id from the Auth0 user id, stamps the tenant, workspace, and default permission claims, and refuses an unverified user who has no stored tenant. The gateway creates the tenant record in Redis the first time it sees a verified tenant it does not know, using one atomic script.

**Pros**:
- No public callback from Auth0 into a private gateway, so it works in local compose and in production without exposing a new route.
- The tenant id is stable and opaque with no metadata write, so a failed Action write cannot lose the identity.
- Reuses Redis, the existing claim boundary, and the existing portal session.

**Cons**:
- Tenant creation happens on the first request rather than at signup, so a user who never calls the API owns no record.
- The derivation must never change, or existing tenants become unreachable.
- Redis becomes the source of truth for tenant records and needs durable persistence.

### Option 2: Portal calls a provision endpoint after the Auth0 callback

The portal detects a first login and calls a dedicated gateway route with the new token.

**Pros**:
- Provisioning is explicit and observable in one place.
- The tenant can be created from a richer form, such as a company name.

**Cons**:
- Adds a second failure point before the dashboard can load.
- Any other client, such as a machine key or a future mobile app, has to repeat the call.
- The route needs a careful authorization carve out because the token may not yet carry a tenant.

### Option 3: Auth0 Action calls the gateway on login

The Action posts to a gateway endpoint to create the tenant during login.

**Pros**:
- The record exists before the first product request.
- One place owns creation.

**Cons**:
- Couples login to an internal service and turns an Auth0 outage or a gateway outage into a login outage.
- Auth0 cloud cannot reach a local compose network, so development and production diverge.

### Option 4: Keep signup manual

An operator creates the user in Auth0 and seeds the tenant by hand.

**Pros**:
- No new attack surface and no new code.

**Cons**:
- Every new customer waits for an operator.
- The product cannot be tried without a conversation, which defeats the free tier.

## Decision

**Chosen option**: Option 1: Auth0 signup with a derived tenant and lazy gateway provisioning.

Open self serve signup through Auth0 Universal Login. A verified user without a stored tenant gets a derived `tenant_` identifier and the member scopes. Every token carries a workspace name from the email local part, so both new and existing tenants show a real label. The gateway provisions the tenant record in Redis on first sight. New tenants start with 20 requests per minute and a 0 dollar paid budget, so free models work and paid models return 402. The development tenant keeps its current seeded values.

Specific calls:

- Tenant id is `tenant_` plus the first 16 hexadecimal characters of SHA-256 of the Auth0 `sub`. The Action is the only component that derives the id; the gateway treats the claim as opaque and checks only the `tenant_` prefix and length. Runner up: a random id stored in `app_metadata`, rejected because it depends on a metadata write succeeding.
- The tenant record reuses the `tenant:{tenant_id}:config` hash already read by the model default feature. Runner up: a separate `tenant:{tenant_id}:meta` key, rejected because two keys for one tenant invite drift.
- The workspace name is a namespaced `workspace_name` claim stamped from the email local part, falling back to `My workspace`. The gateway writes `display_name` from that claim and never derives it from the full email. Runner up: the portal derives it from the email, rejected because the gateway also needs a display name for the record.
- Provisioning is one Lua script that checks whether the record exists and writes every field only when it is absent, so creation is atomic, happens once, and never overwrites existing fields. Per field `HSETNX` was rejected because a half written record could survive. Runner up: a watched transaction, rejected for extra round trips and retry code.
- Provisioning runs inside `resolve_active_tenant` after JWT verification, and only when the token carries a `workspace_name` claim stamped by the Post Login Action. API keys and M2M tokens never provision, so `owner_user_id` is always a real user `sub`.
- The seeded `tenant_alpha` is created at startup with 60 requests per minute and a 50 dollar budget when absent, and the dev token maps carry `workspace_name: AgentShield Enterprise`.
- The landing page is minimal: brand, one value line, Sign in, Create account, and a link to pricing. Pricing becomes public again.
- Signup limits live in settings as `signup_free_rpm` default 20 and `signup_free_budget_usd` default 0, so an operator can change them without a code edit.

## Rationale

The gateway is the only component that sees every authenticated request, and it already holds the tenant state. Creating the record there removes a network hop and a new public route, and it keeps the same code path for a browser, a machine key, and any future client. Auth0 cannot reach a local compose network, which rules out the Action callback for development even if it were attractive in production.

A deterministic id avoids a distributed write during login. The Action only needs the user id to compute a value the gateway will accept, and the id stays stable across logins, devices, and Action redeploys. The cost is that the derivation becomes a contract: changing it would orphan existing tenants. That is acceptable because the value is written into every tenant scoped record and can be migrated deliberately if it ever must change.

A 0 dollar budget with free models is deliberate. The chat route already compares `current_spend + calculated_cost` against the cap, so a cost of 0 passes and a paid model fails. That gives a new tenant a real product experience without a card, while keeping the paid path closed.

## Feature design

**Data model sketch**:

Redis hash `tenant:{tenant_id}:config` (one per tenant):

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `tenant_id` | string | yes | none | `tenant_` plus 16 hex characters |
| `display_name` | string | yes | `workspace_name` claim, else `My workspace` | Shown in the portal |
| `rate_limit_rpm` | integer | yes | 20 | Read by the limiter |
| `daily_budget_usd` | float | yes | 0 | Read by the chat budget gate |
| `plan` | string | yes | `free` | Future paid plans use this |
| `status` | string | yes | `active` | No other state in this slice |
| `owner_user_id` | string | yes | Auth0 `sub` | One user per tenant |
| `created_at` | string | yes | current UTC time | ISO 8601 |
| `default_model` | string | no | absent | Owned by the model feature, never written here |

Existing keys are unchanged: `tenant:{tenant_id}:tier`, `tenant:{tenant_id}:entitlements`, `budget:{tenant_id}:{date}`, `rate_limit:{tenant_id}`, and the key store.

The seeded development record uses `tenant_alpha`, `AgentShield Enterprise`, 60 requests per minute, 50 dollars, plan `dev`, owner `user_dev_123`.

**State transitions**:

`absent` to `active` on the first verified request from a JWT principal. No other transitions in this slice. Suspension and deletion are follow-ups.

**API surface**:

| Surface | Kind | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `GET /` | portal page | none | landing with Sign in and Create account | public | none |
| `GET /pricing` | portal page | none | pricing content | public | none |
| Auth0 Universal Login | external | `screen_hint=signup` | verified user session | public | unverified email refused |
| Post Login Action | Auth0 trigger | `user.sub`, `user.email`, `user.email_verified`, `user.app_metadata` | `tenant_id`, `permissions`, `workspace_name` claims | Auth0 | throws for unverified new users |
| `ensure_tenant(...)` | gateway internal | tenant id, display name, owner id | created or existing record | verified JWT with a `workspace_name` claim | none |
| Existing chat route | gateway | prompt, optional model | completion, model, cost | bearer or key | 402 budget, 429 rate |

No new public gateway route is added.

**Value sourcing**:

| Action | Value produced or displayed | Source |
|---|---|---|
| Tenant id | `tenant_` plus 16 hex of SHA-256(`sub`) | Auth0 `sub` claim, derived only in the Action; the gateway trusts the claim |
| Display name | email local part | Auth0 `email` local part, stamped as `workspace_name` by the Action; the gateway reads the claim, else `My workspace` |
| Owner | Auth0 user id | `sub` claim |
| Rate limit | 20 for a new tenant | `settings.signup_free_rpm` |
| Paid budget | 0 for a new tenant | `settings.signup_free_budget_usd` |
| Plan and status | `free`, `active` | constants at provisioning |
| Created time | ISO 8601 UTC | gateway clock at provisioning |
| Default model | first catalog model | model registry in `gateway/models.py` |
| Member scopes | `tools:execute`, `logs:read`, `keys:write` | Action default set only when no permissions are stored; stored `app_metadata.permissions` wins field by field |
| Sidebar name | `workspace_name` claim, fallback `AgentShield Enterprise` when absent | Auth0 ID token, read by `AuthService`; dev tokens carry `AgentShield Enterprise` |
| Cost of a request | 0 for catalog models, rate card otherwise | `gateway/models.py` and `gateway/pricing.py` |
| Current spend | budget key for the UTC day | Redis `budget:{tenant_id}:{date}` |
| Verification state | `email_verified` | Auth0 user profile |

**Key invariants**:

- Exactly one record per tenant id. Creation is atomic and idempotent.
- Provisioning never overwrites an existing field, especially `default_model`, `tier`, and `entitlements`.
- Only a verified human JWT principal can provision, discriminated by the `workspace_name` claim. API key and M2M principals never do.
- The gateway never recomputes the tenant id; it trusts the verified claim after checking the `tenant_` prefix.
- A new tenant never receives an admin scope.
- The tenant id is stable for the life of the Auth0 user.
- `tenant_alpha` keeps 60 requests per minute and a 50 dollar budget.
- The budget gate allows a 0 cost model at a 0 dollar cap because the comparison includes the calculated cost.
- All tenant reads and writes use the tenant id from authenticated state, never a client header.

**Security model**:

The landing page and pricing page are public. The dashboard and all data routes remain authenticated. The Action refuses unverified users who have no tenant and refuses to overwrite stored tenant or permission values. The gateway trusts the namespaced tenant claim only after JWT verification, as it does today. Tenant isolation is unchanged: every record and every usage key includes the tenant id. New tenants get no `telemetry:admin`, so platform health and redrive stay operator only. The display name is the local part of an email, which is limited personal data already present in the Auth0 profile; the full email is not copied into Redis.

**Configuration required**:

- Auth0 dashboard: enable signups on the database connection, keep the Post Login Action deployed, and confirm the callback and logout URLs include the portal origin.
- `SIGNUP_FREE_RPM`: optional override for the 20 request bucket (default 20).
- `SIGNUP_FREE_BUDGET_USD`: optional override for the 0 dollar paid cap (default 0).

**Critical test scenarios** (each maps to an acceptance criterion):

- Happy path: a visitor uses Create account, verifies, signs in, the first request creates one tenant record, the dashboard loads, and a free model completes, verifies **AC-1**, **AC-2**, **AC-3**, **AC-5**.
- Failure case: two concurrent first requests produce one complete record, verifies **AC-6**.
- Failure case: an unverified user with no stored tenant is refused with the verification message and `tenant:{id}:config` is absent, verifies **AC-4**.
- Failure case: an unverified user who already has a stored tenant still signs in, verifies **AC-4**.
- Failure case: an unknown API key returns 401 and creates no record, verifies **AC-7**.
- Failure case: an M2M token for an absent tenant creates no record, verifies **AC-7**.
- Auth and permission: a new tenant lacks `telemetry:admin`, cannot read another tenant's keys or logs, and a paid model at a 0 dollar budget returns 402, verifies **AC-5**, **AC-7**.
- Regression: the dev token still resolves `tenant_alpha` at 60 requests per minute and 50 dollars, and the sidebar shows its workspace name, verifies **AC-8**, **AC-9**.

## Build plan

The project uses Tracer Bullet: ship the thinnest working thread from a public page to a provisioned tenant and a free model response, then thicken. The tenant store and the Action come first because every later slice depends on a real tenant record.

1. Update `auth0/actions/add-tenant-claims.js` to stamp the workspace name on every token, derive the tenant id for a verified user with no stored tenant, stamp the member scopes only when none are stored, honor existing metadata field by field, and refuse an unverified user who has no stored tenant with the verification message. Add a Node test for the pure derivation and permission logic. Satisfies **AC-3**, **AC-4**.
2. Add `gateway/tenants.py` with the atomic check and write script, a config read helper, the new settings defaults, and a startup seed for `tenant_alpha`. Satisfies **AC-2**, **AC-6**, **AC-9**.
3. Call the provisioning helper from `resolve_active_tenant` after JWT verification, only for tokens that carry the `workspace_name` claim, and replace the static tenant lookup in `verify_rate_limit_and_auth` and the rate limiter fallback with the Redis record, keeping the static config only as a development fallback. Satisfies **AC-2**, **AC-7**, **AC-9**.
4. Add the free versus paid budget regression at a 0 dollar cap, confirming the existing comparison already returns 402 only for a positive cost. Satisfies **AC-5**.
5. Build the public landing component, add the signup method to `AuthService`, redirect an already authenticated visitor to the dashboard, and make pricing public. Satisfies **AC-1**.
6. Read the workspace claim in `AuthService` and bind the sidebar label to it, add `workspace_name: AgentShield Enterprise` to the dev token maps, and keep the development fallback. Satisfies **AC-8**.
7. Add the end to end and isolation tests across the Action logic, gateway provisioning, chat limits, and portal controls. Satisfies **AC-1** through **AC-9**.

The data model needs no relational migration. The Redis seed is the only data initialization.

## Consequences

**Positive**:
- A visitor can become a working tenant without an operator.
- Tenant creation is atomic, idempotent, and lives next to the data it governs.
- The free tier is usable without a payment method, while paid models stay closed.
- The existing development tenant and its tests are preserved.

**Negative or tradeoffs**:
- One person owns one tenant. Teams and invitations wait for a later slice.
- The tenant id derivation is now a contract. Changing it later requires a migration.
- Redis is the tenant registry, so a Redis loss without persistence loses tenants.
- Open signup widens the abuse surface. Email verification is the only gate in this slice.
- A Redis loss without persistence re-provisions tenants at their defaults and loses usage history, including spend.
- The workspace name is an email local part, which can be ugly or reveal a personal address.

**Neutral**:
- Auth0 dashboard configuration and an Action redeploy are required to ship.
- The `tenant_alpha` seed is a deliberate development exception.
- A user who signs up but never calls the API owns no Redis record.

## Follow-up

- [ ] Add invitations and multiple users per tenant.
- [ ] Turn on Auth0 Attack Protection and add an edge rate limit for signup attempts.
- [ ] Let a tenant rename its workspace.
- [ ] Add paid plan upgrades through the billing slice.
- [ ] Decide whether tenant provisioning should emit a typed telemetry event, which would extend the event schema.
- [ ] Add suspension and account deletion with explicit state transitions.
- [ ] Confirm Redis persistence and backup expectations for tenant records.
