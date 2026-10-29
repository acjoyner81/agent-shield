"""Spec 0016: self serve signup tenant records and lazy provisioning."""

from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

from gateway import auth, main, rate_limit, tenants

TENANT_ID = "tenant_0123456789abcdef"
OTHER_TENANT_ID = "tenant_fedcba9876543210"


def make_request(headers: dict[str, str] | None = None) -> Request:
    raw_headers = [
        (key.lower().encode(), value.encode()) for key, value in (headers or {}).items()
    ]
    return Request(
        {
            "type": "http",
            "method": "GET",
            "path": "/v1/models",
            "query_string": b"",
            "headers": raw_headers,
        }
    )


def claims_for(tenant_id: str, workspace: str | None = "Ada") -> dict[str, object]:
    claims: dict[str, object] = {
        "sub": "auth0|ada",
        auth.TENANT_CLAIM: tenant_id,
        auth.PERMISSIONS_CLAIM: ["tools:execute", "logs:read", "keys:write"],
    }
    if workspace is not None:
        claims[auth.WORKSPACE_CLAIM] = workspace
    return claims


def test_ensure_tenant_writes_the_full_free_record(fake_redis):
    created = tenants.ensure_tenant(fake_redis, TENANT_ID, "Ada", "auth0|ada")

    assert created is True
    record = fake_redis.hgetall(f"tenant:{TENANT_ID}:config")
    assert record["tenant_id"] == TENANT_ID
    assert record["display_name"] == "Ada"
    assert record["rate_limit_rpm"] == "20"
    assert record["daily_budget_usd"] == "0.0"
    assert record["plan"] == "free"
    assert record["status"] == "active"
    assert record["owner_user_id"] == "auth0|ada"
    assert record["created_at"]
    assert "default_model" not in record


def test_ensure_tenant_never_overwrites_an_existing_record(fake_redis):
    tenants.ensure_tenant(fake_redis, TENANT_ID, "Ada", "auth0|ada")
    fake_redis.hset(f"tenant:{TENANT_ID}:config", "default_model", "ollama/llama3.2")

    created = tenants.ensure_tenant(fake_redis, TENANT_ID, "Someone else", "auth0|other")

    assert created is False
    record = fake_redis.hgetall(f"tenant:{TENANT_ID}:config")
    assert record["display_name"] == "Ada"
    assert record["default_model"] == "ollama/llama3.2"


def test_ensure_tenant_leaves_a_partial_record_untouched(fake_redis):
    key = f"tenant:{TENANT_ID}:config"
    fake_redis.hset(key, mapping={"display_name": "Existing"})

    created = tenants.ensure_tenant(fake_redis, TENANT_ID, "Ada", "auth0|ada")

    assert created is False
    assert fake_redis.hgetall(key) == {"display_name": "Existing"}


def test_seed_dev_tenant_keeps_its_60_rpm_and_50_dollar_budget(fake_redis):
    assert tenants.seed_dev_tenant(fake_redis) is True

    record = fake_redis.hgetall("tenant:tenant_alpha:config")
    assert record["display_name"] == "AgentShield Enterprise"
    assert record["rate_limit_rpm"] == "60"
    assert record["daily_budget_usd"] == "50.0"
    assert record["plan"] == "dev"
    assert tenants.seed_dev_tenant(fake_redis) is False


def test_concurrent_first_calls_create_one_complete_record(fake_redis):
    from concurrent.futures import ThreadPoolExecutor

    def provision() -> bool:
        return tenants.ensure_tenant(fake_redis, TENANT_ID, "Ada", "auth0|ada")

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: provision(), range(8)))

    assert results.count(True) == 1
    record = fake_redis.hgetall(f"tenant:{TENANT_ID}:config")
    assert record["tenant_id"] == TENANT_ID
    assert record["display_name"] == "Ada"
    assert record["rate_limit_rpm"] == "20"


def test_an_unknown_api_key_is_rejected_without_creating_a_tenant(fake_redis):
    client = TestClient(main.app)

    response = client.get(
        "/v1/usage/summary",
        headers={"X-Tenant-API-Key": "key_not_real"},
    )

    assert response.status_code == 401
    assert fake_redis.keys("tenant:*:config") == []


@pytest.mark.asyncio
async def test_a_verified_signup_provisions_once_on_first_request(fake_redis, monkeypatch):
    monkeypatch.setattr(
        auth, "verify_token_credentials", lambda token: claims_for(TENANT_ID)
    )
    request = make_request({"Authorization": "Bearer token"})

    assert await auth.resolve_active_tenant(request) == TENANT_ID
    first = fake_redis.hgetall(f"tenant:{TENANT_ID}:config")

    second_request = make_request({"Authorization": "Bearer token"})
    assert await auth.resolve_active_tenant(second_request) == TENANT_ID
    second = fake_redis.hgetall(f"tenant:{TENANT_ID}:config")

    assert first == second
    assert first["display_name"] == "Ada"


@pytest.mark.asyncio
async def test_a_token_without_a_workspace_claim_does_not_provision(fake_redis, monkeypatch):
    monkeypatch.setattr(
        auth,
        "verify_token_credentials",
        lambda token: claims_for(OTHER_TENANT_ID, workspace=None),
    )

    await auth.resolve_active_tenant(make_request({"Authorization": "Bearer token"}))

    assert fake_redis.exists(f"tenant:{OTHER_TENANT_ID}:config") == 0


@pytest.mark.asyncio
async def test_a_seeded_tenant_is_never_provisioned_by_a_user_token(fake_redis, monkeypatch):
    monkeypatch.setattr(
        auth,
        "verify_token_credentials",
        lambda token: claims_for("tenant_alpha"),
    )

    await auth.resolve_active_tenant(make_request({"Authorization": "Bearer token"}))

    assert fake_redis.exists("tenant:tenant_alpha:config") == 0


@pytest.mark.asyncio
async def test_the_rate_limiter_reads_the_tenant_record(fake_redis):
    tenants.ensure_tenant(fake_redis, TENANT_ID, "Ada", "auth0|ada")
    request = make_request()
    request.state.principal_verified = True
    request.state.tenant_id = TENANT_ID
    request.state.user_id = "auth0|ada"
    request.state.permissions = set()
    from starlette.responses import Response

    response = Response()

    await rate_limit.verify_rate_limit(request, response)

    assert response.headers["X-RateLimit-Limit"] == "20"


def test_chat_limits_come_from_the_tenant_record(fake_redis):
    tenants.ensure_tenant(
        fake_redis,
        TENANT_ID,
        "Ada",
        "auth0|ada",
        rate_limit_rpm=20,
        daily_budget_usd=0.0,
    )

    info = main.verify_rate_limit_and_auth(TENANT_ID)

    assert info["rate_limit_rpm"] == 20
    assert info["daily_budget_usd"] == 0.0


def test_a_partial_dev_record_keeps_the_static_limits(fake_redis):
    """An older default model write can leave the record without limit fields."""
    fake_redis.hset(
        "tenant:tenant_alpha:config",
        "default_model",
        "ollama/llama3.2",
    )

    info = main.verify_rate_limit_and_auth("tenant_alpha")

    assert info["rate_limit_rpm"] == 60
    assert info["daily_budget_usd"] == 50.0


def test_an_unknown_tenant_still_gets_a_403(fake_redis):
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as raised:
        main.verify_rate_limit_and_auth("tenant_unknown")

    assert raised.value.status_code == 403


def test_free_model_passes_and_paid_model_is_refused_at_a_zero_budget(
    fake_redis, monkeypatch
):
    tenants.ensure_tenant(
        fake_redis,
        TENANT_ID,
        "Ada",
        "auth0|ada",
        daily_budget_usd=0.0,
    )
    monkeypatch.setattr(
        auth, "verify_token_credentials", lambda token: claims_for(TENANT_ID)
    )
    client = TestClient(main.app)
    headers = {"Authorization": "Bearer token"}

    with patch(
        "gateway.rate_limit.check_token_bucket", return_value=(True, 19, 20, 1, 0)
    ):
        free = client.post(
            "/v1/chat/completions",
            headers=headers,
            json={"prompt": "hello free model", "model": "ollama/llama3.2"},
        )
        paid = client.post(
            "/v1/chat/completions",
            headers=headers,
            json={"prompt": "hello paid model", "model": "gpt-4o-mini"},
        )

    assert free.status_code == 200
    assert free.json()["cost_usd"] == 0.0
    assert paid.status_code == 402
    assert paid.json()["detail"]["max_budget_usd"] == 0.0
