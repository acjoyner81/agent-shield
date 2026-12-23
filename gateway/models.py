"""Free model catalog and per-tenant default model selection.

The catalog is a static JSON file, deliberately free-only: local Ollama models
and hosted free tiers, all priced at zero. Cost stays a first-class reading
(``0.0``, not ``None``), so the billing surface keeps agreeing with what the
registry advertises.

The tenant default lives in the same ``tenant:{tenant}:config`` hash the rest
of the control plane reads, so a single Redis read answers "which model does
this tenant use".
"""

import json
import logging
import redis
from pathlib import Path
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict

from config.settings import settings
from gateway.auth import resolve_active_tenant

logger = logging.getLogger("agentshield.models")
router = APIRouter(prefix="/v1/models", tags=["models"])

REGISTRY_PATH = Path(__file__).resolve().parent / "models_registry.json"
DEFAULT_MODEL_FALLBACK = "ollama/llama3.2"
CONFIG_HASH_SUFFIX = "config"
DEFAULT_MODEL_FIELD = "default_model"


def get_redis_client() -> redis.Redis:
    return redis.Redis.from_url(settings.redis_url, decode_responses=True)


class ModelDefinition(BaseModel):
    model_id: str
    display_name: str
    provider_id: str
    input_cost_per_1k: float = 0.0
    output_cost_per_1k: float = 0.0


class DefaultModelRequest(BaseModel):
    model: str

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {
                    "summary": "Use a local model",
                    "description": "Pin the tenant to a free, locally hosted Ollama model.",
                    "value": {"model": "ollama/llama3.2"},
                }
            ]
        }
    )


def load_registry() -> list[ModelDefinition]:
    """Load the free catalog. A missing or malformed file yields an empty list."""
    try:
        raw = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        logger.error(f"Model registry not found at {REGISTRY_PATH}")
        return []
    except Exception as exc:
        logger.error(f"Failed to read model registry {REGISTRY_PATH}: {exc}")
        return []

    models = []
    for entry in raw.get("models", []) if isinstance(raw, dict) else []:
        try:
            models.append(ModelDefinition(**entry))
        except Exception as exc:
            logger.warning(f"Ignoring malformed model entry {entry!r}: {exc}")
    return models


def registry_model(model_id: str) -> Optional[ModelDefinition]:
    return next((m for m in load_registry() if m.model_id == model_id), None)


def default_model_for(tenant_id: str, client: Optional[redis.Redis] = None) -> str:
    """The tenant's chosen model, else the first catalog entry.

    Kept as a plain function (not a dependency) so the chat route and the
    GET /default endpoint read the same rule instead of duplicating it.
    """
    client = client or get_redis_client()
    config_key = f"tenant:{tenant_id}:{CONFIG_HASH_SUFFIX}"
    chosen = client.hget(config_key, DEFAULT_MODEL_FIELD)
    if chosen:
        return str(chosen)

    registry = load_registry()
    if registry:
        return registry[0].model_id
    return DEFAULT_MODEL_FALLBACK


@router.get(
    "",
    response_model=list[ModelDefinition],
    summary="List available models",
    description="Return the free model catalog with its zero-cost rate card.",
)
async def list_models() -> list[ModelDefinition]:
    return load_registry()


@router.get(
    "/default",
    summary="Get the tenant's default model",
    description="Return the model the authenticated tenant routes to by default.",
)
async def get_default_model(
    tenant_id: Annotated[str, Depends(resolve_active_tenant)],
    client: redis.Redis = Depends(get_redis_client),
) -> dict[str, str]:
    return {"default_model": default_model_for(tenant_id, client)}


@router.post(
    "/default",
    summary="Set the tenant's default model",
    description="Pin the authenticated tenant to a model from the free catalog.",
)
async def set_default_model(
    payload: DefaultModelRequest,
    tenant_id: Annotated[str, Depends(resolve_active_tenant)],
    client: redis.Redis = Depends(get_redis_client),
) -> dict[str, str]:
    if registry_model(payload.model) is None:
        raise HTTPException(
            status_code=400,
            detail=f"Model {payload.model} not found in the free model registry",
        )

    config_key = f"tenant:{tenant_id}:{CONFIG_HASH_SUFFIX}"
    client.hset(config_key, DEFAULT_MODEL_FIELD, payload.model)
    return {"status": "success", "default_model": payload.model}
