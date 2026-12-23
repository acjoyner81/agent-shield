"""Tenant records: atomic provisioning, config reads, and the development seed.

Redis is the tenant registry for self serve signup (Spec 0016). A tenant record
lives in one hash, `tenant:{tenant_id}:config`, which the model default feature
already reads. Creation is one Lua script that checks for the record first, so a
record is either fully written or not written at all and an existing record is
never partially overwritten.
"""

import logging
import string
from datetime import datetime, timezone
from typing import Optional

import redis

from config.settings import settings

logger = logging.getLogger(__name__)

TENANT_ID_PREFIX = "tenant_"
TENANT_ID_HEX_LENGTH = 16
DEV_TENANT_ID = "tenant_alpha"
DEV_WORKSPACE_NAME = "AgentShield Enterprise"
DEV_OWNER_USER_ID = "user_dev_123"

_CONFIG_KEY = "tenant:{tenant_id}:config"

# KEYS[1] is the tenant config hash. ARGV holds the full record in a fixed order.
# The EXISTS check makes creation all or nothing: a second caller after the
# first sees the hash and writes nothing, so a late default can never replace a
# value the tenant already chose, including default_model.
_ENSURE_TENANT_SCRIPT = """
if redis.call('EXISTS', KEYS[1]) == 1 then
  return 0
end
redis.call('HSET', KEYS[1],
  'tenant_id', ARGV[1],
  'display_name', ARGV[2],
  'rate_limit_rpm', ARGV[3],
  'daily_budget_usd', ARGV[4],
  'plan', ARGV[5],
  'status', ARGV[6],
  'owner_user_id', ARGV[7],
  'created_at', ARGV[8])
return 1
"""


def config_key(tenant_id: str) -> str:
    return _CONFIG_KEY.format(tenant_id=tenant_id)


def is_derived_tenant_id(value: object) -> bool:
    """Whether a value is the deterministic id the Post Login Action derives.

    Only these are provisioned lazily. A seeded or operator assigned tenant such
    as `tenant_alpha` keeps whatever record it already has, and a value that is
    not derived never becomes a new tenant by accident.
    """
    if not isinstance(value, str):
        return False
    if not value.startswith(TENANT_ID_PREFIX):
        return False
    suffix = value[len(TENANT_ID_PREFIX):]
    return len(suffix) == TENANT_ID_HEX_LENGTH and all(
        character in string.hexdigits for character in suffix
    )


def ensure_tenant(
    r_client: redis.Redis,
    tenant_id: str,
    display_name: str,
    owner_user_id: str,
    *,
    rate_limit_rpm: Optional[int] = None,
    daily_budget_usd: Optional[float] = None,
    plan: str = "free",
) -> bool:
    """Create a tenant record once. Returns True when this call created it."""
    rpm = settings.signup_free_rpm if rate_limit_rpm is None else rate_limit_rpm
    budget = (
        settings.signup_free_budget_usd
        if daily_budget_usd is None
        else daily_budget_usd
    )
    created = r_client.eval(
        _ENSURE_TENANT_SCRIPT,
        1,
        config_key(tenant_id),
        tenant_id,
        display_name or "My workspace",
        str(int(rpm)),
        str(float(budget)),
        plan,
        "active",
        owner_user_id or "",
        datetime.now(timezone.utc).isoformat(),
    )
    return bool(created)


def read_tenant_config(
    r_client: redis.Redis, tenant_id: str
) -> Optional[dict[str, str]]:
    """Return the stored tenant record, or None when the tenant is unknown."""
    data = r_client.hgetall(config_key(tenant_id))
    if not isinstance(data, dict):
        return None
    return data or None


def seed_dev_tenant(r_client: redis.Redis) -> bool:
    """Create the seeded development tenant when it is absent.

    Runs at startup so the dev token and the static fallback agree with a fresh
    Redis. It never overwrites a record, so a developer who changed the bucket or
    budget keeps their values.
    """
    return ensure_tenant(
        r_client,
        DEV_TENANT_ID,
        DEV_WORKSPACE_NAME,
        DEV_OWNER_USER_ID,
        rate_limit_rpm=60,
        daily_budget_usd=50.0,
        plan="dev",
    )
