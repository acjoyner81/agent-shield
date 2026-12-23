# Review: free-models branch (2026-10-29)

Reviewer: inline (beam-free; no contrasting model available, so this shares the author's blind spots). Full cross-model review recommended before merge.

## Scope

27 files changed, 778 insertions, 253 deletions. Covers self-serve signup (Spec 0016), OpenShift orchestration (Spec 0017), Prometheus metrics (Spec 0018), help-center chatbot restore, shell UI restore, and OpenAPI fixes.

## Findings

### Major

1. `gateway/main.py` — `verify_rate_limit_and_auth` falls back to static `TENANT_CONFIG` when no Redis record exists. A self-serve tenant always has a record, but a race between provisioning and the first chat request could read before the record is written. Mitigation: provisioning runs inside `resolve_active_tenant` before the route, so the record should exist. Acceptable.

2. `portal-frontend/src/app/core/guards/auth.guard.ts` — `getTokenSilently()` now runs on every guarded route load. If the session is expired, this triggers a silent renewal attempt that may fail with `login_required`, caught and redirected to sign-in. Acceptable, but adds latency on every navigation.

3. `gateway/middleware.py` — `record_request` is called in the `finally` block, so even failed requests (5xx) are counted. This is correct for metrics but the `path` normalization uses `request.scope.get("route")` which may be None for 404s, falling back to the raw path (could include IDs). Minor cardinality risk.

### Minor / Nits

4. `docs/specs/0017` and `0018` are still `Proposed`. Should be advanced to `In Progress` once development starts.

5. `deploy/kubernetes/base/servicemonitor.yaml` uses `namespace: acjoyner-dev` hardcoded. Should use Kustomize namespace override instead.

6. `gateway/routers/help_assistant.py` — `emit_token_usage` call does not pass `redis_client`, so it uses the default global client. Consistent with other call sites.

7. `portal-frontend/src/app/app.html` — the notification panel and profile menu use inline template logic. Consider extracting to a component for testability.

### Strengths

- Atomic tenant provisioning via Lua script is well designed.
- OpenAPI schema fix (transitive reference pruning) is correct and tested.
- Test coverage is thorough (435 backend, 205 portal, 14 Action).

## Verdict

Approve with nits. No blockers. Minor items are cosmetic or environment-specific.

Reviewed by beam-free (inline, not a contrasting model). For an independent second opinion from a different provider, switch your model with `/model` and re-run /check review. Full findings in this file.
