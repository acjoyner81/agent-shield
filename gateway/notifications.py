"""Notification delivery idempotency and dead letter routing."""

import json
import time
from typing import Awaitable, Callable

from fastapi import APIRouter
from pydantic import BaseModel
from redis import asyncio as aioredis

from config.settings import settings

NOTIFICATION_IDEMPOTENCY_PREFIX = "notification"
NOTIFICATION_IDEMPOTENCY_TTL_SECONDS = 86_400
NOTIFICATION_DELIVERY_TTL_SECONDS = 86_400
NOTIFICATION_DLQ_KEY = "notification:dlq"

Delivery = Callable[[dict], Awaitable[None]]

router = APIRouter(prefix="/v1/notifications", tags=["notifications"])


class NotificationRequest(BaseModel):
    notification_id: str
    channel: str
    recipient: str
    payload: dict = {}


def notification_delivery_key(notification_id: str, channel: str, recipient: str) -> str:
    return f"{NOTIFICATION_IDEMPOTENCY_PREFIX}:{notification_id}:{channel}:{recipient}"


async def claim_notification_delivery(
    notification_id: str,
    channel: str,
    recipient: str,
    ttl_seconds: int = NOTIFICATION_DELIVERY_TTL_SECONDS,
) -> bool:
    client = aioredis.from_url(settings.redis_url, decode_responses=True)
    try:
        key = notification_delivery_key(notification_id, channel, recipient)
        claimed = await client.set(
            key,
            json.dumps(
                {
                    "notification_id": notification_id,
                    "channel": channel,
                    "recipient": recipient,
                    "claimed_at": time.time(),
                }
            ),
            nx=True,
            ex=ttl_seconds,
        )
        return bool(claimed)
    finally:
        await client.aclose()


async def release_notification_delivery(
    notification_id: str,
    channel: str,
    recipient: str,
) -> None:
    client = aioredis.from_url(settings.redis_url, decode_responses=True)
    try:
        await client.delete(notification_delivery_key(notification_id, channel, recipient))
    finally:
        await client.aclose()


async def route_notification_to_dlq(
    notification_id: str,
    channel: str,
    recipient: str,
    reason: str,
) -> None:
    client = aioredis.from_url(settings.redis_url, decode_responses=True)
    try:
        await client.lpush(
            NOTIFICATION_DLQ_KEY,
            json.dumps(
                {
                    "notification_id": notification_id,
                    "channel": channel,
                    "recipient": recipient,
                    "reason": reason,
                    "failed_at": time.time(),
                }
            ),
        )
    finally:
        await client.aclose()


async def deliver_notification(
    notification_id: str,
    channel: str,
    recipient: str,
    deliver: Delivery,
    ttl_seconds: int = NOTIFICATION_DELIVERY_TTL_SECONDS,
) -> bool:
    if not await claim_notification_delivery(notification_id, channel, recipient, ttl_seconds):
        return True
    try:
        await deliver(
            {
                "notification_id": notification_id,
                "channel": channel,
                "recipient": recipient,
                "payload": {},
            }
        )
    except Exception:
        await route_notification_to_dlq(notification_id, channel, recipient, "delivery_failed")
        raise
    return True


async def _send_notification(payload: dict) -> None:
    return None


@router.post("", include_in_schema=False)
async def deliver_notification_endpoint(payload: NotificationRequest) -> dict[str, object]:
    delivered = await deliver_notification(
        notification_id=payload.notification_id,
        channel=payload.channel,
        recipient=payload.recipient,
        deliver=_send_notification,
    )
    return {
        "delivered": delivered,
        "notification_id": payload.notification_id,
        "channel": payload.channel,
        "recipient": payload.recipient,
    }
