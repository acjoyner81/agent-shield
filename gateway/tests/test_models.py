"""Free model catalog and tenant default selection.

The catalog is the product promise: every offered model costs zero. These tests
lock that, the default-model lifecycle, and the chat route's agreement with the
catalog.
"""

import hashlib
import os
import time

import pytest
from fastapi.testclient import TestClient
from unittest.mock import patch

from gateway.main import app
from gateway.models import DEFAULT_MODEL_FALLBACK, load_registry

client = TestClient(app)
BEARER = {"Authorization": "Bearer dev-mock-token"}


@pytest.fixture(autouse=True)
def enable_dev_mode():
    os.environ["DEV_MODE"] = "true"
    yield
    os.environ.pop("DEV_MODE", None)


def allow_requests():
    """Stand in for a tenant with a full token bucket."""
    return patch("gateway.rate_limit.check_token_bucket", return_value=(True, 59, 60, 1, 0))


def _budget_key(tenant_id: str = "tenant_alpha") -> str:
    return f"budget:{tenant_id}:{time.strftime('%Y-%m-%d', time.gmtime())}"


def test_registry_contains_only_free_models():
    models = load_registry()
    assert models, "the free model registry should not be empty"
    assert all(m.input_cost_per_1k == 0.0 for m in models)
    assert all(m.output_cost_per_1k == 0.0 for m in models)
    assert "ollama" in {m.provider_id for m in models}


def test_list_models_returns_the_free_catalog(fake_redis):
    with allow_requests():
        response = client.get("/v1/models")

    assert response.status_code == 200
    body = response.json()
    assert len(body) == len(load_registry())
    assert all(model["input_cost_per_1k"] == 0.0 for model in body)


def test_portal_alias_lists_models(fake_redis):
    with allow_requests():
        response = client.get("/api/v1/models")

    assert response.status_code == 200
    assert response.json()[0]["model_id"] == load_registry()[0].model_id


def test_default_falls_back_to_the_first_catalog_model(fake_redis):
    with allow_requests():
        response = client.get("/v1/models/default", headers=BEARER)

    assert response.status_code == 200
    assert response.json()["default_model"] == load_registry()[0].model_id


def test_set_default_is_persisted_and_read_back(fake_redis):
    target = load_registry()[-1].model_id

    with allow_requests():
        written = client.post("/v1/models/default", headers=BEARER, json={"model": target})
        read = client.get("/v1/models/default", headers=BEARER)

    assert written.status_code == 200
    assert written.json()["default_model"] == target
    assert read.json()["default_model"] == target
    assert fake_redis.hget("tenant:tenant_alpha:config", "default_model") == target


def test_set_default_rejects_a_model_outside_the_catalog(fake_redis):
    with allow_requests():
        response = client.post("/v1/models/default", headers=BEARER, json={"model": "gpt-4o"})

    assert response.status_code == 400
    assert "not found" in response.json()["detail"]


def test_saved_default_is_used_when_chat_omits_model(fake_redis):
    target = "ollama/mistral"

    with allow_requests():
        client.post("/v1/models/default", headers=BEARER, json={"model": target})
        response = client.post(
            "/v1/chat/completions",
            headers=BEARER,
            json={"prompt": "route me to the tenant default"},
        )

    assert response.status_code == 200
    assert response.json()["cost_usd"] == 0.0
    assert response.json()["model"] == target
    expected_cache = (
        "cache:"
        + hashlib.sha256(
            f"tenant_alpha:{target}:0.7:route me to the tenant default".encode()
        ).hexdigest()
    )
    assert fake_redis.exists(expected_cache) == 1


def test_chat_with_a_free_model_charges_nothing(fake_redis):
    with allow_requests():
        response = client.post(
            "/v1/chat/completions",
            headers=BEARER,
            json={"prompt": "a free run", "model": "ollama/llama3.2"},
        )

    assert response.status_code == 200
    assert response.json()["cost_usd"] == 0.0
    assert float(fake_redis.get(_budget_key()) or 0.0) == 0.0


def test_chat_with_a_paid_model_still_prices_from_the_rate_card(fake_redis):
    """The catalog is free, but an explicit legacy model is not silently free."""
    with allow_requests():
        response = client.post(
            "/v1/chat/completions",
            headers=BEARER,
            json={"prompt": "a paid run", "model": "gpt-4o"},
        )

    assert response.status_code == 200
    # 150 mock tokens at gpt-4o's $0.0025 / 1k rate.
    assert response.json()["cost_usd"] == pytest.approx(0.000375)


def test_model_routes_are_not_published_in_the_public_contract():
    schema = client.get("/openapi.json").json()
    assert "/v1/models" not in schema["paths"]
    assert "/v1/models/default" not in schema["paths"]
    assert DEFAULT_MODEL_FALLBACK in {m.model_id for m in load_registry()}
