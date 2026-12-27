"""Notification delivery idempotency and dead letter routing."""

from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from gateway import notifications
from gateway.main import app

client = TestClient(app)


@pytest.mark.asyncio
async def test_claim_notification_delivery_first_claim_wins(fake_redis):
    assert await notifications.claim_notification_delivery("evt_1", "push", "user_7") is True
    assert await notifications.claim_notification_delivery("evt_1", "push", "user_7") is False


@pytest.mark.asyncio
async def test_claim_notification_delivery_sets_ttl(fake_redis):
    assert await notifications.claim_notification_delivery("evt_2", "email", "user_7") is True
    key = notifications.notification_delivery_key("evt_2", "email", "user_7")
    assert fake_redis.get(key) is not None
    assert 0 < fake_redis.ttl(key) <= notifications.NOTIFICATION_DELIVERY_TTL_SECONDS


@pytest.mark.asyncio
async def test_deliver_notification_dedupes_when_already_claimed(fake_redis):
    deliver = AsyncMock()
    assert await notifications.deliver_notification("evt_3", "push", "user_7", deliver) is True
    deliver.assert_awaited_once()
    assert await notifications.deliver_notification("evt_3", "push", "user_7", deliver) is True
    deliver.assert_awaited_once()


@pytest.mark.asyncio
async def test_deliver_notification_routes_to_dlq_on_failure(fake_redis):
    deliver = AsyncMock(side_effect=RuntimeError("boom"))
    with pytest.raises(RuntimeError):
        await notifications.deliver_notification("evt_4", "email", "user_999", deliver)
    assert fake_redis.lrange(notifications.NOTIFICATION_DLQ_KEY, 0, -1) != []


def test_deliver_notification_endpoint_returns_delivered(fake_redis):
    response = client.post(
        "/v1/notifications",
        json={"notification_id": "evt_5", "channel": "push", "recipient": "user_7", "payload": {}},
    )
    assert response.status_code == 200
    assert response.json()["delivered"] is True
    key = notifications.notification_delivery_key("evt_5", "push", "user_7")
    assert fake_redis.get(key) is not None


def test_deliver_notification_endpoint_dedupes_redelivery(fake_redis):
    body = {"notification_id": "evt_6", "channel": "email", "recipient": "user_7", "payload": {}}
    first = client.post("/v1/notifications", json=body)
    second = client.post("/v1/notifications", json=body)
    assert first.status_code == second.status_code == 200
    assert first.json()["delivered"] is True
    assert second.json()["delivered"] is True
