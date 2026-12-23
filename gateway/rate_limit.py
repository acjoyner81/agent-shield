"""Tenant token bucket rate limiting module for AgentShield Gateway."""

import math
import time
from typing import Optional, Tuple
import redis
from fastapi import HTTPException, Request, Response, status

from config.settings import settings
from gateway.auth import resolve_active_tenant
from gateway.telemetry import emit_rate_limit_exceeded
from gateway.tenants import read_tenant_config

DEFAULT_TENANT_RPM = 60# Mappings for Stripe subscription tiers stored in Redis
TIER_LIMIT_MAP = {
    "starter": getattr(settings, "starter_rpm", 20),
    "pro": getattr(settings, "pro_rpm", 100),
    "enterprise": getattr(settings, "enterprise_rpm", 1000),
}

r = redis.Redis.from_url(settings.redis_url, decode_responses=True)


def get_redis_client() -> redis.Redis:
    return r


def check_token_bucket(
    r_client: redis.Redis,
    tenant_id: str,
    capacity: int = DEFAULT_TENANT_RPM,
    cost: float = 1.0,
    now: Optional[float] = None,
) -> Tuple[bool, int, int, int, int]:
    """
    Evaluates token bucket capacity for tenant in Redis.
    Key format: rate_limit:{tenant_id}
    Returns: (allowed, remaining_tokens, limit, reset_seconds, retry_after_seconds)
    """
    if now is None:
        now = time.time()

    key = f"rate_limit:{tenant_id}"
    refill_rate = capacity / 60.0  # tokens per second

    try:
        data = r_client.hgetall(key)
    except Exception:
        # If Redis interaction fails, allow request safely
        return True, capacity - 1, capacity, 0, 0

    if not data:
        tokens = float(capacity)
        last_updated = now
    else:
        tokens = float(data.get("tokens", capacity))
        last_updated = float(data.get("last_updated", now))
        elapsed = max(0.0, now - last_updated)
        tokens = min(float(capacity), tokens + elapsed * refill_rate)

    if tokens >= cost:
        remaining_tokens = tokens - cost
        try:
            r_client.hset(
                key,
                mapping={
                    "tokens": str(remaining_tokens),
                    "last_updated": str(now),
                },
            )
            r_client.expire(key, 3600)
        except Exception:
            pass

        remaining_int = int(remaining_tokens)
        reset_seconds = (
            math.ceil((capacity - remaining_tokens) / refill_rate)
            if refill_rate > 0
            else 0
        )
        return True, remaining_int, capacity, reset_seconds, 0
    else:
        needed = cost - tokens
        retry_after = (
            math.ceil(needed / refill_rate) if refill_rate > 0 else 1
        )
        reset_seconds = (
            math.ceil((capacity - tokens) / refill_rate)
            if refill_rate > 0
            else 0
        )
        return False, 0, capacity, reset_seconds, retry_after


def extract_tenant_id(request: Request) -> Optional[str]:
    """Return the tenant of an already verified principal, or None.

    Only a credential that passed `resolve_active_tenant` binds a tenant, so this
    can never be steered by a caller supplied header (spec 0012 AC-3).
    """
    state = getattr(request, "state", None)
    if state and getattr(state, "principal_verified", False) and getattr(state, "tenant_id", None):
        return str(state.tenant_id)
    return None


async def verify_rate_limit(request: Request, response: Response) -> Optional[str]:
    """Debit the authenticated tenant's bucket, or return None for an anonymous request.

    This is an app-level dependency, so it resolves before every route's own auth
    dependency. It authenticates the principal itself rather than trusting a
    header: an unauthenticated caller must not be able to choose whose bucket to
    spend, nor to provoke a 429 ahead of the 401 the route would have returned.
    """
    path = request.url.path

    if (
        not (path.startswith("/v1") or path.startswith("/api/v1"))
        or path in ("/health", "/metrics", "/docs", "/openapi.json", "/redoc", "/v1/webhooks/stripe")
    ):
        return None

    try:
        await resolve_active_tenant(request)
    except HTTPException:
        # Anonymous or invalid credential. The route's own auth dependency owns
        # the 401; the limiter simply has nobody to charge.
        return None

    tenant_id = extract_tenant_id(request)
    if not tenant_id:
        return None

    r_client = get_redis_client()

    # 1. Primary: the tenant record written at provisioning, which is where a
    # self serve tenant's 20 RPM lives (Spec 0016).
    capacity = None
    try:
        tenant_config = read_tenant_config(r_client, tenant_id)
        if tenant_config and tenant_config.get("rate_limit_rpm") is not None:
            capacity = int(float(tenant_config["rate_limit_rpm"]))
    except Exception:
        pass

    # 2. Dynamic lookup from Redis (set by Stripe webhooks).
    if capacity is None:
        try:
            tier = r_client.get(f"tenant:{tenant_id}:tier")
            if tier and tier in TIER_LIMIT_MAP:
                capacity = TIER_LIMIT_MAP[tier]
        except Exception:
            pass

    # 3. Fallback: Local TENANT_CONFIG
    if capacity is None:
        from gateway.main import TENANT_CONFIG
        tenant_info = next(
            (v for k, v in TENANT_CONFIG.items() if v.get("tenant_id") == tenant_id),
            None,
        )
        if tenant_info and "rate_limit_rpm" in tenant_info:
            capacity = int(tenant_info["rate_limit_rpm"])

    # 4. Final Fallback: Default free tier setting or constant
    if capacity is None:
        capacity = getattr(settings, "default_free_rpm", DEFAULT_TENANT_RPM)

    allowed, remaining, limit, reset, retry_after = check_token_bucket(
        r_client, tenant_id, capacity=capacity
    )

    if allowed:
        response.headers["X-RateLimit-Limit"] = str(limit)
        response.headers["X-RateLimit-Remaining"] = str(remaining)
        response.headers["X-RateLimit-Reset"] = str(reset)
        return tenant_id
    else:
        trace_id = "unknown"
        traceparent = request.headers.get("traceparent")
        if traceparent and "-" in traceparent:
            trace_id = traceparent.split("-")[1]

        user_id = getattr(request.state, "user_id", "unknown")

        # Synchronous direct call. `emit_rate_limit_exceeded` is a plain function
        # that pushes to Redis and returns the event JSON, not a coroutine, so
        # wrapping it in `asyncio.create_task` raised TypeError and turned every
        # 429 into a 500 before the response could be built. The 429 branch must
        # not depend on telemetry succeeding, and it must not await anything.
        emit_rate_limit_exceeded(
            tenant_id=tenant_id,
            user_id=user_id,
            trace_id=trace_id,
            span_id=trace_id[:16] if trace_id and len(trace_id) >= 16 else "unknown",
            rate_limit_remaining=0,
        )

        headers = {
            "Retry-After": str(retry_after),
            "X-RateLimit-Limit": str(limit),
            "X-RateLimit-Remaining": "0",
            "X-RateLimit-Reset": str(reset),
        }
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Tenant rate limit exceeded",
            headers=headers,
        )